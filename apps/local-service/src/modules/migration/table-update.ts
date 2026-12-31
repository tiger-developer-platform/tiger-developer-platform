import type { MigrationTable, MigrationTableProgress } from '@tiger-developer-platform/contracts';

import { errorText, isConnectionLost } from '../database/drivers/transaction-sessions.service';
import { createTable, estimateRows, columnsOf, rangeKeyOf, rowsOf, runStatement, tableRef } from './catalog';
import { splitRange, RETRIES, StoppedError, TableCopy, TRANSIENT, wait, type CopyContext, type TableState, type UpdateState } from './table-copy';
import { duplicateKeys, oldValuesTable, planUpdate, sourceRows, updateStatements, workRows, workTable, type PartRange, type UpdatePlan, type UpdateStatements } from './update-sql';

const TIMEOUT_MS = 12 * 3_600_000;
const MAX_PARTS = 2000;

/** Runs an update migration; `state` is kept up to date for the screen and for going on later. */
export class TableUpdate {
  private readonly progress: MigrationTableProgress;
  private readonly kept: UpdateState;

  constructor(
    private readonly context: CopyContext,
    private readonly definition: Parameters<typeof planUpdate>[2],
    private readonly state: TableState,
    /** Part of the names of the tables it makes. */
    private readonly name: string,
  ) {
    this.progress = state.progress;
    this.kept = state.update ??= { work: null, old: null };
  }

  private get table(): MigrationTable {
    return this.definition.tables[0];
  }

  async run(resumed: boolean): Promise<void> {
    const { progress, context } = this;
    progress.startedAt ??= new Date().toISOString();
    Object.assign(progress, { finishedAt: null, error: null, status: 'preparing' });
    try {
      const plan = planUpdate(context.source, context.target, this.definition, await columnsOf(context.target, this.table.target));
      progress.method = plan.reason ? 'work' : 'inside';
      let rows = plan.reason ? '' : sourceRows(context.source, context.target, this.table, plan);
      // Shows a mistake in a condition before anything is made.
      updateStatements(context.target, this.table, plan, plan.reason ? sourceRows(context.source, context.target, this.table, plan) : rows);
      if (plan.reason) {
        await this.fillWorkTable(plan, resumed);
        rows = workRows(context.target, plan, this.kept.work!.table);
      }
      const statements = updateStatements(context.target, this.table, plan, rows);
      if (!resumed || this.state.parts.every((part) => part.state !== 'done')) await this.prepare(plan, rows);
      progress.status = 'copying';
      context.save(true);
      await this.updateParts(plan, statements);
      progress.status = 'finishing';
      progress.fraction = 1;
      await this.dropWorkTable();
      if (progress.written === 0) progress.warnings.push('No row was changed: either no row of the target has the match values of the source, or all have the new values already.');
      progress.status = 'done';
    } catch (error) {
      const stopped = context.stopping();
      progress.status = stopped ? 'stopped' : 'failed';
      progress.error = stopped ? null : errorText(error);
    }
    context.monitor.step = null;
    // Every part is one transaction: it is in the target as a whole or not at all, and may be run again.
    progress.resumable = progress.status !== 'done';
    progress.finishedAt = new Date().toISOString();
    context.save(true);
  }

  private assertRunning(): void {
    if (this.context.stopping()) throw new StoppedError();
  }

  /** Runs a statement in the target that a stop interrupts; returns the rows it changed or read. */
  private async execute(sql: string, maxRows = 1) {
    const { target, readers } = this.context;
    this.assertRunning();
    const handles: Array<{ cancel(): Promise<void> }> = [];
    try {
      return await target.driver.executeQuery(target.connection, target.password, sql, [], {
        maxRows,
        timeoutMs: TIMEOUT_MS,
        onCancelAvailable: (cancel) => {
          handles.push({ cancel });
          readers.add(handles[0]);
          if (this.context.stopping()) void cancel().catch(() => undefined);
        },
      });
    } finally {
      for (const handle of handles) readers.delete(handle);
    }
  }

  /** Copies the source's rows to the target, as any other table. */
  private async fillWorkTable(plan: UpdatePlan, resumed: boolean): Promise<void> {
    const { context, progress, kept } = this;
    if (!kept.work) {
      const name = await this.freeName('TDP_WORK');
      // Fails if someone else makes a table of this name meanwhile. Only a table made here is kept in the state, so no other one is ever dropped.
      await createTable(context.target, workTable(context.source, context.target, this.table, plan, name));
      kept.work = { table: name, copy: newCopy(name, progress) };
      context.save(true);
    }
    const { copy, table: workName } = kept.work;
    if ((copy.progress.status as string) === 'done') return;
    const table = workTable(context.source, context.target, this.table, plan, workName);
    const follow = () => {
      Object.assign(progress, { read: copy.progress.read, rejected: copy.progress.rejected, errors: copy.progress.errors, estimatedRows: copy.progress.estimatedRows });
      // Filling the work table counts as the first half.
      progress.fraction = copy.progress.fraction === null ? null : copy.progress.fraction / 2;
    };
    progress.status = 'copying';
    await new TableCopy(
      {
        ...context,
        options: { ...context.options, writeMode: 'insert', verify: false },
        onWritten: () => undefined,
        save: (now) => {
          follow();
          context.save(now);
        },
      },
      table,
      copy,
    ).run(resumed && copy.progress.startedAt !== null);
    follow();
    this.assertRunning();
    if (copy.progress.status !== 'done') throw new Error(`Work table ${workName}: ${copy.progress.error ?? 'it could not be filled'}`);
    progress.warnings.push(...copy.progress.warnings);
  }

  /** A table name that the target does not have yet. */
  private async freeName(prefix: string): Promise<string> {
    for (let attempt = 1; attempt <= 20; attempt++) {
      const name = `${prefix}_${this.name}${attempt > 1 ? `_${attempt}` : ''}`;
      if ((await columnsOf(this.context.target, name)).length === 0) return name;
    }
    throw new Error(`The target has tables named ${prefix}_${this.name} already.`);
  }

  private async dropWorkTable(): Promise<void> {
    const { kept } = this;
    if (!kept.work) return;
    const { table } = kept.work;
    try {
      await runStatement(this.context.target, `DROP TABLE ${tableRef(this.context.target, table)}`);
      kept.work = null;
    } catch (error) {
      this.progress.warnings.push(`Work table ${table} is no longer needed but could not be dropped: ${errorText(error)}`);
    }
  }

  /** Looks for duplicates, makes the table of the old values and splits the target. */
  private async prepare(plan: UpdatePlan, rows: string): Promise<void> {
    const { target, monitor } = this.context;
    const { state, kept, progress, table } = this;
    if (plan.update.duplicates === 'stop') {
      monitor.step = 'Looking for rows of the source with the same match values';
      const found = await this.execute(duplicateKeys(rows, plan), 3);
      if (found.rows.length) {
        const examples = found.rows.map((row) => Object.values(row).map(String)).map((values) => `${values.slice(0, -1).join(', ')} (${values.at(-1)} rows)`);
        // Going on reads the source again: it may have been corrected.
        await this.dropWorkTable();
        throw new Error(`Several rows of the source have the same match values, so the new value is not clear: ${examples.join('; ')}${found.truncated ? '; …' : ''}. Choose what to do with duplicates.`);
      }
    }
    if (plan.update.keepOld && !kept.old) {
      const name = await this.freeName('TDP_OLD');
      await createTable(target, oldValuesTable(target, plan, name));
      kept.old = name;
      this.context.save(true);
    }
    monitor.step = 'Splitting the target table';
    const key = await rangeKeyOf(target, table.target, await columnsOf(target, table.target));
    const estimate = (await estimateRows(target, table.target)) ?? Number((await rowsOf(target, `SELECT COUNT(*) AS n FROM ${tableRef(target, table.target)}`).catch(() => []))[0]?.n ?? 0);
    const count = Math.min(MAX_PARTS, Math.ceil(estimate / plan.update.rowsPerPart));
    state.key = null;
    state.parts = [{ range: null, last: null, state: 'waiting' }];
    // A key that is itself changed would move rows to another part.
    if (count > 1 && key && !plan.set.some((column) => key.expression === `T.${target.driver.dialect.quoteIdentifier(column.target)}`)) {
      const { rows: found } = await this.execute(`SELECT MIN(${key.expression}) AS low, MAX(${key.expression}) AS high FROM ${tableRef(target, table.target)} T`);
      const bounds = key.bounds ?? Object.values(found[0] ?? {}).map((value) => String(value ?? ''));
      if (bounds.length === 2 && bounds.every((value) => /^-?\d+(\.\d+)?$/.test(value))) {
        state.key = key;
        state.parts = splitRange(bounds[0], bounds[1], count).map((range) => ({ range, last: null, state: 'waiting' }));
      }
    } else if (count > 1) {
      progress.warnings.push(`${table.target} has no numeric key to split it by: all rows are updated in one transaction.`);
    }
    monitor.step = null;
  }

  private async updateParts(plan: UpdatePlan, statements: UpdateStatements): Promise<void> {
    const { state, kept, progress, context } = this;
    const { monitor } = context;
    const base = kept.work ? 0.5 : 0;
    const watched = monitor.open('target', this.table.target);
    try {
      for (const [index, part] of state.parts.entries()) {
        if (part.state === 'done') continue;
        const range: PartRange | undefined = part.range && state.key ? { expression: state.key.expression, range: part.range } : undefined;
        watched.is('writing');
        part.state = 'started';
        if (state.parts.length > 1) monitor.step = `Part ${index + 1} of ${state.parts.length}`;
        if (plan.update.keepOld) await this.attempt(statements.keep(kept.old!, range));
        const changed = await this.attempt(statements.update(range));
        part.state = 'done';
        progress.written += changed;
        watched.rows += changed;
        monitor.wrote(changed);
        context.onWritten(changed);
        progress.fraction = base + ((index + 1) / state.parts.length) * (1 - base);
        context.save(true);
        watched.is('pausing');
        await context.pace(changed);
      }
    } finally {
      watched.closed();
    }
  }

  /** Runs a statement again when another transaction was in the way. */
  private async attempt(sql: string): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await this.execute(sql)).rowCount;
      } catch (error) {
        if (this.context.stopping() || isConnectionLost(error) || !TRANSIENT.test(errorText(error)) || attempt >= RETRIES) throw error;
        this.context.monitor.stats.retries++;
        await wait(200 * 2 ** attempt);
      }
    }
  }
}

function newCopy(name: string, progress: MigrationTableProgress): TableState {
  return {
    progress: { ...progress, target: name, status: 'waiting', errors: [], warnings: [], startedAt: null, finishedAt: null },
    key: null,
    parts: [{ range: null, last: null, state: 'waiting' }],
    // Made for this run: it may be emptied to start again.
    fresh: true,
    targetKey: false,
  };
}

