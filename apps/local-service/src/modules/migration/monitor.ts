import type { MigrationActivity, MigrationConnection, MigrationSide, MigrationStats } from '@tiger-developer-platform/contracts';

import { rowBytes } from '../database/drivers/bulk/bulk';
import { rowsOf, type Endpoint } from './catalog';
import type { CellValue } from '../database/drivers/bulk/values';

type Side = MigrationConnection['side'];
type State = MigrationConnection['state'];

/** Rows whose size is measured; the others of the batch count as their average. */
const MEASURED_ROWS = 50;
/** What is left of a second's weight one second later: about the last ten seconds count. */
const DECAY = 0.9;
/** Difference of the busy shares at which one side is called the slower one. */
const CLEARLY = 0.15;

export const newStats = (): MigrationStats => ({ peakSource: 0, peakTarget: 0, batches: 0, rowsRead: 0, rowsWritten: 0, bytes: 0, readMs: 0, writeMs: 0, retries: 0 });

/** One connection of a running migration, and what it is doing. */
export class WatchedConnection {
  state: State = 'connecting';
  session: string | null = null;
  rows = 0;
  since: number;
  private counted: number;

  constructor(
    private readonly monitor: RunMonitor,
    readonly id: number,
    readonly side: Side,
    readonly table: string,
  ) {
    this.since = this.counted = monitor.now();
  }

  is(state: State): void {
    if (state === this.state) return;
    this.count();
    const opened = this.state === 'connecting';
    this.state = state;
    this.since = this.counted;
    if (opened) this.monitor.opened(this.side);
  }

  /** Adds the time since the last call to that of the present state. */
  count(): void {
    const now = this.monitor.now();
    this.monitor.spent(this.side, this.state, now - this.counted);
    this.counted = now;
  }

  closed(): void {
    this.count();
    this.monitor.connections.delete(this);
  }
}

/** Keeps what a run's connections are doing, for the screen. Changes nothing about the copy. */
export class RunMonitor {
  readonly connections = new Set<WatchedConnection>();
  /** What the run does beside copying rows, such as creating an index. */
  step: string | null = null;
  readonly limits: Record<Side, number | null> = { source: null, target: null };
  readonly others: Record<Side, number> = { source: 0, target: 0 };
  private lastId = 0;
  /** Milliseconds and rows of the last seconds, older ones weighing less. */
  private readonly recent = { source: { busy: 0, idle: 0, rows: 0 }, target: { busy: 0, idle: 0, rows: 0 }, paused: 0, elapsed: 0 };
  private ticked: number;

  constructor(
    readonly stats: MigrationStats,
    readonly parallel: number,
    readonly now: () => number = Date.now,
  ) {
    this.ticked = now();
  }

  open(side: Side, table: string): WatchedConnection {
    const connection = new WatchedConnection(this, ++this.lastId, side, table);
    this.connections.add(connection);
    return connection;
  }

  opened(side: Side): void {
    const peak = side === 'source' ? 'peakSource' : 'peakTarget';
    this.stats[peak] = Math.max(this.stats[peak], this.openOn(side));
  }

  private openOn = (side: Side) => [...this.connections].filter((connection) => connection.side === side && connection.state !== 'connecting').length;

  spent(side: Side, state: State, ms: number): void {
    if (state === 'reading') this.stats.readMs += ms;
    if (state === 'writing') this.stats.writeMs += ms;
    if (state === 'connecting') return;
    if (state === 'pausing') this.recent.paused += ms;
    this.recent[side][state === 'reading' || state === 'writing' ? 'busy' : 'idle'] += ms;
  }

  /** Rows that were handed to the target. */
  wrote(rows: number): void {
    this.stats.rowsWritten += rows;
    this.recent.target.rows += rows;
  }

  /** Rows that were read. */
  batch(rows: CellValue[][]): void {
    this.stats.batches++;
    this.stats.rowsRead += rows.length;
    this.recent.source.rows += rows.length;
    const measured = Math.min(rows.length, MEASURED_ROWS);
    if (measured === 0) return;
    let bytes = 0;
    // Spread over the batch: neighbours are often alike.
    for (let index = 0; index < measured; index++) bytes += rowBytes(rows[Math.floor((index * rows.length) / measured)]);
    this.stats.bytes += Math.round((bytes / measured) * rows.length);
  }

  /** Called every second. */
  tick(): void {
    for (const connection of this.connections) connection.count();
    for (const side of [this.recent.source, this.recent.target]) {
      side.busy *= DECAY;
      side.idle *= DECAY;
      side.rows *= DECAY;
    }
    const now = this.now();
    this.recent.elapsed = (this.recent.elapsed + now - this.ticked) * DECAY;
    this.ticked = now;
    this.recent.paused *= DECAY;
  }

  private busy(side: Side): number | null {
    const { busy, idle } = this.recent[side];
    return busy + idle < 500 ? null : busy / (busy + idle);
  }

  private rate(side: Side): number | null {
    const elapsed = this.recent.elapsed + this.now() - this.ticked;
    return elapsed < 500 ? null : Math.round((this.recent[side].rows / elapsed) * 1000);
  }

  private side = (side: Side): MigrationSide => ({ open: this.openOn(side), busy: this.openOn(side) ? this.busy(side) : null, rowsPerSecond: this.rate(side), limit: this.limits[side], others: this.others[side] });

  activity(parts: MigrationActivity['parts']): MigrationActivity {
    const now = this.now();
    const [source, target] = [this.side('source'), this.side('target')];
    const { recent } = this;
    let slower: MigrationActivity['slower'] = null;
    if (source.busy !== null && target.busy !== null) {
      if (recent.paused > (recent.target.busy + recent.target.idle) * 0.3) slower = 'limit';
      else if (Math.abs(source.busy - target.busy) >= CLEARLY) slower = source.busy > target.busy ? 'source' : 'target';
    }
    return {
      parallel: this.parallel,
      source,
      target,
      slower,
      parts,
      step: this.step,
      connections: [...this.connections].map(({ id, side, table, state, since, rows, session }) => ({ id, side, table, state, sinceMs: now - since, rows, session })),
    };
  }
}

/** How many sessions the connection's user may have at once; null when there is no limit, or it is not known. */
export async function sessionLimit(side: Endpoint): Promise<number | null> {
  const query = {
    oracle: `SELECT limit AS "limit" FROM user_resource_limits WHERE resource_name = 'SESSIONS_PER_USER'`,
    postgresql: 'SELECT rolconnlimit AS "limit" FROM pg_roles WHERE rolname = current_user',
    mysql: 'SELECT @@max_user_connections AS `limit`',
    mariadb: 'SELECT @@max_user_connections AS `limit`',
  }[side.connection.type as string];
  if (!query) return null;
  // UNLIMITED on Oracle, -1 on PostgreSQL and 0 on MySQL stand for none.
  const limit = Number((await rowsOf(side, query).catch(() => []))[0]?.limit);
  return Number.isInteger(limit) && limit > 0 ? limit : null;
}
