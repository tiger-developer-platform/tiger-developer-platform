import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { MigrationDefinition, MigrationKind, MigrationRun, MigrationRunStatus, MigrationRunSummary, MigrationStats, MigrationTable, MigrationTableProgress } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';

import { StorageService } from '../../core/storage/storage.service';
import { ConnectionsService } from '../database/connections/connections.service';
import { connectionShares } from '../database/drivers/connection-limits';
import { assertWritable } from '../database/drivers/read-only';
import { errorText } from '../database/drivers/transaction-sessions.service';
import { runStatement, tableRef, type Endpoint } from './catalog';
import { newStats, RunMonitor, sessionLimit } from './monitor';
import { mappingProblem, MigrationPlannerService } from './planner.service';
import { StoppedError, TableCopy, type CopyContext, type TableState } from './table-copy';
import { TableUpdate } from './table-update';
import { MigrationUpdatesService } from './updates.service';

const MAX_RUNNING = 2;
const KEPT_RUNS = 500;
const SAVE_EVERY_MS = 1000;
/** Points of the speed chart; then two become one. */
const TIMELINE_POINTS = 240;

interface RunState {
  tables: TableState[];
  timeline: number[];
  timelineStep: number;
  stats?: MigrationStats;
}

interface RunRow {
  id: string;
  name: string;
  kind: MigrationKind;
  status: MigrationRunStatus;
  source_name: string;
  target_name: string;
  table_count: number;
  row_count: number;
  definition_json: string;
  state_json: string;
  started_at: string;
  finished_at: string | null;
  active_ms: number;
  rejected: number;
  problem: string | null;
  imported: number;
}

interface ActiveRun {
  run: MigrationRunSummary;
  definition: MigrationDefinition;
  state: RunState;
  stopping: boolean;
  readers: CopyContext['readers'];
  monitor: RunMonitor;
  /** When this part of the run began, and the time spent before it. */
  began: number;
  activeBefore: number;
  savedAt: number;
}

const newProgress = (table: MigrationTable): MigrationTableProgress => ({
  id: table.id,
  source: table.source ?? 'Query',
  target: table.target,
  status: 'waiting',
  method: null,
  created: false,
  read: 0,
  written: 0,
  skipped: 0,
  rejected: 0,
  estimatedRows: null,
  fraction: null,
  error: null,
  errors: [],
  warnings: [],
  sourceCount: null,
  targetCount: null,
  resumable: true,
  startedAt: null,
  finishedAt: null,
});

/** Runs migrations in the background, and keeps them so that a stopped one can go on. */
@Injectable()
export class MigrationRunsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MigrationRunsService.name);
  private readonly active = new Map<string, ActiveRun>();

  constructor(
    private readonly storage: StorageService,
    private readonly planner: MigrationPlannerService,
    private readonly connections: ConnectionsService,
    private readonly updates: MigrationUpdatesService,
  ) {}

  private get db() {
    return this.storage.getDatabase();
  }

  /** Runs that were going on when the app was closed have stopped. */
  onModuleInit(): void {
    const rows = this.db.prepare("SELECT * FROM migration_runs WHERE status IN ('running', 'stopping')").all() as RunRow[];
    for (const row of rows) {
      const state = JSON.parse(row.state_json) as RunState;
      for (const { progress, key, fresh, targetKey } of state.tables) {
        if (['done', 'failed', 'waiting'].includes(progress.status)) continue;
        const begun = progress.status !== 'preparing';
        Object.assign(progress, { status: 'stopped', resumable: !begun || key !== null || fresh || targetKey } satisfies Partial<MigrationTableProgress>);
      }
      this.db.prepare("UPDATE migration_runs SET status = 'stopped', finished_at = ?, state_json = ? WHERE id = ?").run(new Date().toISOString(), JSON.stringify(state), row.id);
    }
  }

  onModuleDestroy(): void {
    // The state on disk is that of the last batches; the next start marks the run as stopped.
    for (const run of this.active.values()) {
      run.stopping = true;
      this.save(run);
    }
    this.active.clear();
  }

  list(): MigrationRunSummary[] {
    const rows = this.db
      .prepare('SELECT id, name, kind, status, source_name, target_name, table_count, row_count, started_at, finished_at, active_ms, rejected, problem, imported FROM migration_runs ORDER BY started_at DESC LIMIT ?')
      .all(KEPT_RUNS) as RunRow[];
    return rows.map((row) => {
      const active = this.active.get(row.id);
      return active ? this.summary(active) : this.rowSummary(row);
    });
  }

  get(id: string): MigrationRun {
    const active = this.active.get(id);
    if (active) {
      const { state } = active;
      const current = state.tables.find(({ progress }) => progress.status === 'copying');
      const parts = current?.key ? { done: current.parts.filter((part) => part.state === 'done').length, total: current.parts.length } : null;
      return { ...this.detail(this.summary(active), active.definition, state), activity: active.monitor.activity(parts) };
    }
    const row = this.row(id);
    return this.detail(this.rowSummary(row), JSON.parse(row.definition_json) as MigrationDefinition, JSON.parse(row.state_json) as RunState);
  }

  async start(definition: MigrationDefinition): Promise<MigrationRun> {
    const parallel = await this.check(definition);
    const [source, target] = [definition.source, definition.target].map(({ connectionId, schema }) => `${this.connections.findOne(connectionId).name} · ${schema}`);
    const id = randomUUID();
    const state: RunState = {
      tables: definition.tables.map((table) => ({ progress: newProgress(table), key: null, parts: [{ range: null, last: null, state: 'waiting' }], fresh: false, targetKey: false })),
      timeline: [],
      timelineStep: 1,
      stats: newStats(),
    };
    const run: MigrationRunSummary = {
      id,
      name: definition.name.trim() || (definition.update ? `${definition.tables[0].source ?? 'Query'} → ${definition.tables[0].target}` : `${source} → ${target}`),
      kind: definition.update ? 'update' : 'insert',
      status: 'running',
      sourceName: source,
      targetName: target,
      tables: definition.tables.length,
      rows: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      activeMs: 0,
      rejected: 0,
      problem: null,
      imported: false,
    };
    this.db
      .prepare(
        `INSERT INTO migration_runs (id, name, kind, status, source_name, target_name, table_count, row_count, definition_json, state_json, started_at, finished_at, active_ms)
         VALUES (?, ?, ?, 'running', ?, ?, ?, 0, ?, ?, ?, NULL, 0)`,
      )
      .run(id, run.name, run.kind, source, target, run.tables, JSON.stringify(definition), JSON.stringify(state), run.startedAt);
    this.db.prepare("DELETE FROM migration_runs WHERE status NOT IN ('running', 'stopping') AND id NOT IN (SELECT id FROM migration_runs ORDER BY started_at DESC LIMIT ?)").run(KEPT_RUNS);
    this.launch(run, definition, state, parallel, false);
    return this.get(id);
  }

  /** Goes on with the tables of a stopped or failed run that are not finished. */
  async resume(id: string): Promise<MigrationRun> {
    if (this.active.has(id)) throw new ConflictException('The migration is running.');
    const row = this.row(id);
    const definition = JSON.parse(row.definition_json) as MigrationDefinition;
    const state = JSON.parse(row.state_json) as RunState;
    const open = state.tables.filter(({ progress }) => progress.status !== 'done');
    if (row.imported) throw new BadRequestException('A run that came from a file cannot go on. Use it again as a new migration.');
    if (open.length === 0) throw new BadRequestException('All tables were copied.');
    if (!open.some(({ progress }) => progress.resumable)) throw new BadRequestException('The remaining tables cannot go on where they stopped. Start a new migration that empties them first.');
    const parallel = await this.check(definition);
    if (this.active.has(id)) throw new ConflictException('The migration is running.');
    const run: MigrationRunSummary = { ...this.rowSummary(row), status: 'running', finishedAt: null };
    this.launch(run, definition, state, parallel, true);
    return this.get(id);
  }

  stop(id: string): MigrationRun {
    const active = this.active.get(id);
    if (!active) throw new NotFoundException('The migration has already ended.');
    active.stopping = true;
    active.run.status = 'stopping';
    // A query that has not returned rows yet would be waited for.
    for (const reader of active.readers) void reader.cancel().catch(() => undefined);
    return this.get(id);
  }

  delete(id: string): void {
    if (this.active.has(id)) throw new ConflictException('Stop the migration before deleting it.');
    const row = this.row(id);
    const work = (JSON.parse(row.state_json) as RunState).tables[0]?.update?.work;
    this.db.prepare('DELETE FROM migration_runs WHERE id = ?').run(id);
    // Left by an update that did not end; nothing can go on with it now.
    if (work && !row.imported) {
      void this.planner
        .endpoint((JSON.parse(row.definition_json) as MigrationDefinition).target)
        .then((target) => runStatement(target, `DROP TABLE ${tableRef(target, work.table)}`))
        .catch((error: unknown) => this.logger.warn(`Work table ${work.table} could not be dropped: ${errorText(error)}`));
    }
  }

  /** Puts the values back that an update kept, as a migration of its own. */
  async undo(id: string): Promise<MigrationRun> {
    const { row, old } = this.oldValues(id);
    return this.start(await this.updates.undo(JSON.parse(row.definition_json) as MigrationDefinition, old, `Undo: ${row.name}`.slice(0, 200)));
  }

  /** Drops the table with the old values. */
  async dropOldValues(id: string): Promise<MigrationRun> {
    const { row, old } = this.oldValues(id);
    const target = await this.planner.endpoint((JSON.parse(row.definition_json) as MigrationDefinition).target);
    assertWritable(target.connection);
    for (const { definition } of this.active.values()) {
      if (definition.tables[0].source === old) throw new ConflictException('The old values are being put back.');
    }
    await runStatement(target, `DROP TABLE ${tableRef(target, old)}`);
    const state = JSON.parse(row.state_json) as RunState;
    state.tables[0].update!.old = null;
    this.db.prepare('UPDATE migration_runs SET state_json = ? WHERE id = ?').run(JSON.stringify(state), id);
    return this.get(id);
  }

  private oldValues(id: string): { row: RunRow; old: string } {
    if (this.active.has(id)) throw new ConflictException('The migration is running.');
    const row = this.row(id);
    const old = (JSON.parse(row.state_json) as RunState).tables[0]?.update?.old;
    if (!old) throw new BadRequestException('This migration kept no old values.');
    return { row, old };
  }

  /** Keeps a run of a file, to look at it; false when it is there already. */
  addImported(run: Pick<MigrationRun, 'id' | 'name' | 'status' | 'sourceName' | 'targetName' | 'rows' | 'startedAt' | 'finishedAt' | 'activeMs' | 'timeline' | 'timelineStep' | 'stats' | 'progress' | 'definition'>): boolean {
    if (this.db.prepare('SELECT 1 FROM migration_runs WHERE id = ?').get(run.id)) return false;
    const { definition } = run;
    const text = (value: unknown, otherwise: string) => (typeof value === 'string' && value.trim() ? value.slice(0, 500) : otherwise);
    const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0);
    const date = (value: unknown) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null);
    const lines = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
    const progress = definition.tables.map((table, index): MigrationTableProgress => {
      const read = run.progress[index];
      const problem = typeof read.error === 'string' ? read.error : null;
      return {
        ...newProgress(table),
        status: ['done', 'failed', 'waiting'].includes(read.status) ? read.status : 'stopped',
        method: ['ranges', 'stream', 'inside', 'work'].includes(read.method!) ? read.method : null,
        created: read.created === true,
        read: count(read.read),
        written: count(read.written),
        skipped: count(read.skipped),
        rejected: count(read.rejected),
        fraction: typeof read.fraction === 'number' ? Math.min(1, Math.max(0, read.fraction)) : null,
        error: problem,
        errors: (Array.isArray(read.errors) ? read.errors : []).flatMap((item) => (typeof item?.message === 'string' && typeof item.row === 'string' ? [{ message: item.message, row: item.row }] : [])),
        warnings: lines(read.warnings),
        sourceCount: typeof read.sourceCount === 'number' ? read.sourceCount : null,
        targetCount: typeof read.targetCount === 'number' ? read.targetCount : null,
        resumable: false,
        startedAt: date(read.startedAt),
        finishedAt: date(read.finishedAt),
      };
    });
    const stats = newStats();
    for (const name of Object.keys(stats) as Array<keyof MigrationStats>) stats[name] = count(run.stats?.[name]);
    const state: RunState = {
      tables: progress.map((item) => ({ progress: item, key: null, parts: [{ range: null, last: null, state: 'waiting' }], fresh: false, targetKey: false })),
      timeline: Array.isArray(run.timeline) ? run.timeline.slice(0, TIMELINE_POINTS).map(count) : [],
      timelineStep: Math.max(1, count(run.timelineStep)),
      ...(run.stats && { stats }),
    };
    const started = date(run.startedAt) ?? new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO migration_runs (id, name, kind, status, source_name, target_name, table_count, row_count, definition_json, state_json, started_at, finished_at, active_ms, rejected, problem, imported)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      )
      .run(run.id, text(run.name, 'Migration'), definition.update ? 'update' : 'insert', run.status === 'done' || run.status === 'failed' ? run.status : 'stopped', text(run.sourceName, '?'), text(run.targetName, '?'), definition.tables.length, count(run.rows), JSON.stringify(definition), JSON.stringify(state), started, date(run.finishedAt) ?? started, count(run.activeMs), ...this.totals(state));
    return true;
  }

  /** Refused rows and the first error, for the list. */
  private totals = (state: RunState): [number, string | null] => [state.tables.reduce((sum, { progress }) => sum + progress.rejected, 0), state.tables.find(({ progress }) => progress.error)?.progress.error ?? null];

  // -------------------------------------------------------------------------

  /** Refuses what cannot run; returns the connections per side it may open. */
  private async check(definition: MigrationDefinition): Promise<number> {
    if (this.active.size >= MAX_RUNNING) throw new ConflictException(`${MAX_RUNNING} migrations are running. Wait for one to end, or stop it.`);
    const [source, target] = await Promise.all([this.planner.endpoint(definition.source), this.planner.endpoint(definition.target)]);
    assertWritable(target.connection);
    if (definition.update) {
      await this.updates.check(definition);
      const problem = mappingProblem(source, target, definition.tables[0]);
      if (problem) throw new BadRequestException(problem);
      return this.parallelFor(definition, source, target);
    }
    const sameSchema = definition.source.connectionId === definition.target.connectionId && definition.source.schema === definition.target.schema;
    const targets = new Set<string>();
    for (const table of definition.tables) {
      if (sameSchema && table.source?.toLowerCase() === table.target.toLowerCase()) throw new BadRequestException(`${table.target}: the source and the target are the same table.`);
      if (targets.has(table.target)) throw new BadRequestException(`${table.target} is the target of two tables.`);
      targets.add(table.target);
      const columns = table.columns.filter((column) => column.include).map((column) => column.target);
      if (new Set(columns).size !== columns.length) throw new BadRequestException(`${table.target}: two columns have the same target.`);
      const problem = mappingProblem(source, target, table);
      if (problem) throw new BadRequestException(problem.startsWith(table.target) ? problem : `${table.target} · ${problem}`);
    }
    return this.parallelFor(definition, source, target);
  }

  /** Connections per side within the limits of both profiles and what other migrations use of them. */
  private parallelFor({ options }: MigrationDefinition, source: Endpoint, target: Endpoint): number {
    const sides = [source, target].map(({ connection }) => connection);
    const wanted = target.bulk.parallelWrites ? options.parallel : 1;
    let parallel = wanted;
    for (const connection of sides) {
      const uses = sides.filter(({ id }) => id === connection.id).length;
      let used = 0;
      for (const { definition, monitor } of this.active.values()) {
        used += monitor.parallel * [definition.source, definition.target].filter(({ connectionId }) => connectionId === connection.id).length;
      }
      const free = connectionShares(connection).migrations - used;
      parallel = Math.min(parallel, Math.floor(free / uses));
      if (parallel < 1) throw new ConflictException(`Another migration uses the connections that ${connection.name} may open. Wait for it to end, or raise the limit in the settings of the connection.`);
    }
    return parallel;
  }

  private launch(run: MigrationRunSummary, definition: MigrationDefinition, state: RunState, parallel: number, resumed: boolean): void {
    // Runs of earlier versions lack some figures.
    state.stats = { ...newStats(), ...state.stats };
    const active: ActiveRun = { run, definition, state, stopping: false, readers: new Set(), monitor: new RunMonitor(state.stats, parallel), began: Date.now(), activeBefore: run.activeMs, savedAt: 0 };
    this.active.set(run.id, active);
    this.save(active);
    this.logger.log(`Migration ${resumed ? 'resumed' : 'started'}: ${run.name} (${run.id})`);
    void this.work(active, resumed)
      .then(
        (status) => this.finish(active, status),
        (error: unknown) => {
          this.logger.error(`Migration ${run.id}: ${errorText(error)}`);
          for (const { progress } of state.tables) {
            if (!['done', 'failed'].includes(progress.status)) Object.assign(progress, { status: 'failed', error: errorText(error) });
          }
          this.finish(active, 'failed');
        },
      )
      .catch((error: unknown) => this.logger.error(`Migration ${run.id} could not be saved: ${errorText(error)}`));
  }

  private async work(active: ActiveRun, resumed: boolean): Promise<MigrationRunStatus> {
    const { definition, state } = active;
    const [source, target] = await Promise.all([this.planner.endpoint(definition.source), this.planner.endpoint(definition.target)]);

    const { monitor } = active;
    for (const [side, { connection }] of [['source', source], ['target', target]] as const) {
      const shares = connectionShares(connection);
      monitor.others[side] = shares.pool + shares.monitor;
    }
    // Only shown: the copy does not wait for them.
    void sessionLimit(source).then((limit) => (monitor.limits.source = limit), () => undefined);
    void sessionLimit(target).then((limit) => (monitor.limits.target = limit), () => undefined);

    let writtenInStep = 0;
    let seconds = 0;
    const clock = setInterval(() => {
      monitor.tick();
      // A point covers `timelineStep` seconds, which grows with the run.
      if (++seconds < state.timelineStep) return;
      state.timeline.push(Math.round(writtenInStep / seconds));
      writtenInStep = 0;
      seconds = 0;
      if (state.timeline.length < TIMELINE_POINTS) return;
      state.timeline = Array.from({ length: TIMELINE_POINTS / 2 }, (_, index) => Math.round((state.timeline[index * 2] + state.timeline[index * 2 + 1]) / 2));
      state.timelineStep *= 2;
    }, 1000);
    const { rowsPerSecond } = definition.options;
    let free = Date.now();
    const context: CopyContext = {
      source,
      target,
      options: { ...definition.options, parallel: monitor.parallel },
      stopping: () => active.stopping,
      onWritten: (rows) => {
        writtenInStep += rows;
        active.run.rows += rows;
      },
      save: (now = false) => {
        if (now || Date.now() - active.savedAt >= SAVE_EVERY_MS) this.save(active);
      },
      pace: async (rows) => {
        if (rowsPerSecond <= 0) return;
        free = Math.max(free, Date.now()) + (rows / rowsPerSecond) * 1000;
        const until = free;
        while (Date.now() < until) {
          if (active.stopping) throw new StoppedError();
          await new Promise((resolve) => setTimeout(resolve, Math.min(250, until - Date.now())));
        }
      },
      readers: active.readers,
      monitor,
    };
    try {
      for (const [index, table] of definition.tables.entries()) {
        const tableState = state.tables[index];
        if (tableState.progress.status === 'done' || (resumed && !tableState.progress.resumable)) continue;
        if (active.stopping) break;
        if (definition.update) await new TableUpdate(context, definition, tableState, active.run.id.slice(0, 8).toUpperCase()).run(resumed);
        else await new TableCopy(context, table, tableState).run(resumed);
      }
    } finally {
      clearInterval(clock);
    }
    const statuses = state.tables.map(({ progress }) => progress.status);
    if (active.stopping && statuses.some((status) => status !== 'done')) return 'stopped';
    return statuses.every((status) => status === 'done') ? 'done' : 'failed';
  }

  private finish(active: ActiveRun, status: MigrationRunStatus): void {
    const { run } = active;
    run.activeMs = this.activeMs(active);
    run.status = status;
    run.finishedAt = new Date().toISOString();
    // Removed by a shutdown: the database is closing.
    if (!this.active.has(run.id)) return;
    try {
      this.save(active);
    } finally {
      this.active.delete(run.id);
    }
    this.logger.log(`Migration ${status}: ${run.name} (${run.id}), ${run.rows} rows in ${Math.round(run.activeMs / 1000)} s`);
  }

  private activeMs = (active: ActiveRun) => (active.run.finishedAt ? active.run.activeMs : active.activeBefore + Date.now() - active.began);

  private save(active: ActiveRun): void {
    if (!this.active.has(active.run.id)) return;
    active.savedAt = Date.now();
    const { run, state } = active;
    this.db
      .prepare('UPDATE migration_runs SET status = ?, row_count = ?, state_json = ?, finished_at = ?, active_ms = ?, rejected = ?, problem = ? WHERE id = ?')
      .run(run.status, run.rows, JSON.stringify(state), run.finishedAt, this.activeMs(active), ...this.totals(state), run.id);
  }

  private row(id: string): RunRow {
    const row = this.db.prepare('SELECT * FROM migration_runs WHERE id = ?').get(id) as RunRow | undefined;
    if (!row) throw new NotFoundException('The migration was not found.');
    return row;
  }

  private summary = (active: ActiveRun): MigrationRunSummary => {
    const [rejected, problem] = this.totals(active.state);
    return { ...active.run, activeMs: this.activeMs(active), rejected, problem };
  };

  private rowSummary = (row: RunRow): MigrationRunSummary => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    status: row.status,
    sourceName: row.source_name,
    targetName: row.target_name,
    tables: row.table_count,
    rows: row.row_count,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    activeMs: row.active_ms,
    rejected: row.rejected,
    problem: row.problem,
    imported: row.imported === 1,
  });

  private detail = (summary: MigrationRunSummary, definition: MigrationDefinition, state: RunState): MigrationRun => ({
    ...summary,
    definition,
    progress: state.tables.map(({ progress }) => progress),
    timeline: state.timeline,
    timelineStep: state.timelineStep,
    activity: null,
    stats: state.stats ? { ...newStats(), ...state.stats } : null,
    oldValues: state.tables[0]?.update?.old ?? null,
  });
}
