import type { MigrationOptions, MigrationTable, MigrationTableProgress } from '@tiger-developer-platform/contracts';

import { PartialWriteError, type BatchLimits, type BulkColumn, type BulkReader, type BulkTarget, type BulkWriter } from '../database/drivers/bulk/bulk';
import { errorText, isConnectionLost } from '../database/drivers/transaction-sessions.service';
import { columnsOf, createTable, estimateRows, indexesOf, rangeKeyOf, rowsOf, runStatement, tableRef, type Endpoint, type RangeKey } from './catalog';
import { parseType } from '../database/drivers/bulk/column-types';
import { cellOf, included, selectionOf, type Selection } from './selection';
import { checkLookups, Lookup } from './lookups';
import type { RunMonitor, WatchedConnection } from './monitor';
import { nextValues, sequenceProblem } from './sequences';
import { countSql, sourceSelect, type KeyRange } from './source-sql';
import { converter, fixedValue, type CellValue } from '../database/drivers/bulk/values';

/** Rows of one part of a table; the size at which work is shared between connections and taken up again. */
const ROWS_PER_RANGE = 200_000;
const MAX_RANGES = 2000;
/** A table smaller than this is read by one connection. */
const SMALL_TABLE = 50_000;
const BATCH_BYTES = 4_000_000;
const KEPT_ERRORS = 50;
const RETRIES = 5;

/** Another transaction was in the way: the same rows can be written again. */
const TRANSIENT = /deadlock|lock (wait )?time-?out|lock request time out|could not serialize|ORA-00060|ORA-30006|SQL0911|SQL0913|SQLCODE=-91[13]|SQLSTATE[:=]? ?(40001|57033)|database is locked/i;

export class StoppedError extends Error {
  constructor() {
    super('Stopped.');
  }
}

/** One part of the work of a table. */
export interface CopyPart {
  range: KeyRange | null;
  /** Key of the last row that is in the target. */
  last: string | null;
  state: 'waiting' | 'started' | 'done';
}

/** What a table's copy needs to go on after a stop; saved with the run. */
export interface TableState {
  progress: MigrationTableProgress;
  key: RangeKey | null;
  parts: CopyPart[];
  /** The run created or emptied the target table: it may do so again. */
  fresh: boolean;
  /** The target has a key by which rows that are there already are found. */
  targetKey: boolean;
}

export interface CopyContext {
  source: Endpoint;
  target: Endpoint;
  options: MigrationOptions;
  /** Set when the user stops the run. */
  stopping(): boolean;
  /** Rows were saved in the target. */
  onWritten(rows: number): void;
  /** Saves the state; `now`: it must be on disk before going on. */
  save(now?: boolean): void;
  /** Waits while the run is over its rows per second. */
  pace(rows: number): Promise<void>;
  /** Readers that can be interrupted by a stop. */
  readers: Set<BulkReader>;
  monitor: RunMonitor;
}

/** A connection could not be opened: the others can go on without it. */
class NotOpenedError extends Error {
  constructor(readonly reason: unknown) {
    super(errorText(reason));
  }
}

const FEWER = 'Fewer connections than chosen could be opened';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Splits a key's values into parts of equal width. */
export function splitRange(low: string, high: string, count: number): KeyRange[] {
  const whole = (text: string) => BigInt(/^-?\d+/.exec(text)![0]);
  const first = whole(low) - (low.startsWith('-') ? 1n : 0n);
  const end = whole(high) + 1n;
  const parts = BigInt(Math.max(1, count));
  const span = end - first;
  const used = span < parts ? span : parts;
  return Array.from({ length: Number(used) }, (_, index) => ({
    from: String(first + (span * BigInt(index)) / used),
    to: String(first + (span * BigInt(index + 1)) / used),
  }));
}

/** Rows between a reader and the writers: a few batches, so that neither waits for the other. */
class BatchQueue {
  private readonly batches: CellValue[][][] = [];
  private ended = false;
  private failure: unknown = null;
  private waiting: Array<() => void> = [];

  constructor(private readonly capacity: number) {}

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const resolve of waiting) resolve();
  }

  private pause = () => new Promise<void>((resolve) => this.waiting.push(resolve));

  async put(batch: CellValue[][]): Promise<void> {
    while (this.batches.length >= this.capacity && this.failure === null) await this.pause();
    if (this.failure !== null) throw this.failure;
    this.batches.push(batch);
    this.wake();
  }

  /** Gives back a batch that could not be written. */
  putBack(batch: CellValue[][]): void {
    this.batches.unshift(batch);
    this.wake();
  }

  get left(): number {
    return this.batches.length;
  }

  end(): void {
    this.ended = true;
    this.wake();
  }

  fail(error: unknown): void {
    this.failure ??= error;
    this.wake();
  }

  async take(): Promise<CellValue[][] | null> {
    while (this.batches.length === 0 && !this.ended && this.failure === null) await this.pause();
    if (this.failure !== null) throw this.failure;
    const batch = this.batches.shift() ?? null;
    this.wake();
    return batch;
  }
}

/** Copies one table; `state` is kept up to date for the screen and for going on later. */
export class TableCopy {
  private readonly progress: MigrationTableProgress;
  private readonly limits: BatchLimits;
  private targetColumns: BulkColumn[] = [];
  private selection: Selection = { expressions: [], origins: [] };
  /** The connections of the readers, for the screen. */
  private readonly watched = new Map<BulkReader, WatchedConnection>();
  /** Takes the value of each target column out of a row of the source. */
  private cells: Array<(row: CellValue[]) => CellValue> = [];
  /** Columns that are numbered by a sequence of the target. */
  private sequences: Array<{ index: number; name: string; convert: (value: string) => CellValue }> = [];
  /** Columns whose values are found in other tables of the target. */
  private lookups: Array<{ index: number; column: string; cell: number; lookup: Lookup; convert: (value: CellValue) => CellValue }> = [];

  constructor(
    private readonly context: CopyContext,
    private readonly table: MigrationTable,
    private readonly state: TableState,
  ) {
    this.progress = state.progress;
    const { batchRows } = context.options;
    this.limits = { rows: Math.min(batchRows, context.target.bulk.maxBatchRows ?? batchRows), bytes: BATCH_BYTES };
  }

  async run(resumed: boolean): Promise<void> {
    const { progress } = this;
    progress.startedAt ??= new Date().toISOString();
    progress.finishedAt = null;
    progress.error = null;
    progress.warnings = progress.warnings.filter((warning) => !warning.startsWith(FEWER));
    try {
      progress.status = 'preparing';
      this.selection = selectionOf(this.context.source, this.table);
      const goOn = resumed && this.state.parts.some((part) => part.state !== 'waiting');
      if (!goOn) await this.prepare();
      // Read in one go: rows cannot be continued from a position.
      else if (!this.state.key) await this.startAgain();
      await this.describeColumns();
      for (const { column, lookup } of this.lookups) {
        this.context.monitor.step = `Reading the values for ${column}`;
        await lookup.load(this.context.readers, () => this.assertRunning());
      }
      this.assertRunning();
      progress.status = 'copying';
      this.context.monitor.step = null;
      this.context.save(true);
      await this.copy(goOn && this.state.key !== null);
      progress.status = 'finishing';
      progress.fraction = 1;
      this.context.save(true);
      await this.finish();
      progress.status = 'done';
    } catch (error) {
      const stopped = this.context.stopping();
      progress.status = stopped ? 'stopped' : 'failed';
      progress.error = stopped ? null : errorText(error);
    }
    for (const { column, lookup } of this.lookups) {
      const warning = lookup.warning(column);
      if (warning) progress.warnings.push(warning);
    }
    this.context.monitor.step = null;
    progress.resumable = progress.status !== 'done' && this.canGoOn();
    progress.finishedAt = new Date().toISOString();
    this.context.save(true);
  }

  private assertRunning(): void {
    if (this.context.stopping()) throw new StoppedError();
  }

  /** Whether a stopped copy can go on without leaving rows out or writing them twice. */
  private canGoOn(): boolean {
    if (this.state.parts.every((part) => part.state === 'waiting')) return true;
    return this.state.key !== null || this.state.fresh || this.state.targetKey;
  }

  // -------------------------------------------------------------------------
  // Before the rows
  // -------------------------------------------------------------------------

  private async prepare(): Promise<void> {
    const { source, target } = this.context;
    const { table, state, progress } = this;
    // Shows a mistake in a condition or an expression before the target is changed.
    sourceSelect(source, table, this.selection.expressions);
    const problem = (await sequenceProblem(target, table)) ?? (await checkLookups(target, table)).problem;
    if (problem) throw new Error(problem);

    const existing = await columnsOf(target, table.target).catch(() => []);
    const reference = tableRef(target, table.target);
    if (existing.length && table.action === 'recreate') await runStatement(target, `DROP TABLE ${reference}`);
    if (existing.length === 0 || table.action === 'recreate') {
      await createTable(target, table);
      progress.created = true;
      state.fresh = true;
    } else if (table.action === 'empty') {
      this.context.monitor.step = `Emptying ${table.target}`;
      await this.emptyTarget();
      state.fresh = true;
    }
    await this.plan();
  }

  private async startAgain(): Promise<void> {
    if (this.state.fresh) await this.emptyTarget();
    else if (!this.state.targetKey) throw new Error('The copy cannot go on: the target has no key to find the rows that are there already. Start a new migration that empties the table first.');
    Object.assign(this.progress, { read: 0, written: 0, skipped: 0, rejected: 0, errors: [], fraction: null });
    this.state.parts = [{ range: null, last: null, state: this.state.fresh ? 'waiting' : 'started' }];
  }

  private async emptyTarget(): Promise<void> {
    const { target } = this.context;
    const reference = tableRef(target, this.table.target);
    if (target.connection.type !== 'sqlite') {
      const immediate = ['db2', 'db2i'].includes(target.connection.type) ? ' IMMEDIATE' : '';
      try {
        await runStatement(target, `TRUNCATE TABLE ${reference}${immediate}`);
        return;
      } catch {
        // Not allowed for tables that foreign keys point to, or without the right to do it.
      }
    }
    await runStatement(target, `DELETE FROM ${reference}`);
  }

  /** Decides how the rows are read. */
  private async plan(): Promise<void> {
    const { source, options } = this.context;
    const { table, state, progress } = this;
    state.key = null;
    state.parts = [{ range: null, last: null, state: 'waiting' }];
    if (table.source) {
      const estimatedRows = await estimateRows(source, table.source);
      // How many of them a condition leaves is not known.
      progress.estimatedRows = table.where.trim() ? null : estimatedRows;
      const key = await rangeKeyOf(source, table.source, await columnsOf(source, table.source));
      const bounds = key && (key.bounds ?? (await this.keyBounds(key)));
      if (key && bounds) {
        const estimate = estimatedRows ?? 0;
        const count = estimate < SMALL_TABLE ? 1 : Math.min(MAX_RANGES, Math.max(options.parallel * 4, Math.ceil(estimate / ROWS_PER_RANGE)));
        state.key = key;
        state.parts = splitRange(bounds[0], bounds[1], count).map((range) => ({ range, last: null, state: 'waiting' }));
      }
    }
    progress.method = state.key ? 'ranges' : 'stream';
  }

  private async keyBounds(key: RangeKey): Promise<[string, string] | null> {
    const { source } = this.context;
    const [row] = await rowsOf(source, `SELECT MIN(${key.expression}) AS low, MAX(${key.expression}) AS high FROM ${tableRef(source, this.table.source!)} T`);
    const bounds = [row?.low, row?.high].map((value) => String(value ?? ''));
    return bounds.every((value) => /^-?\d+(\.\d+)?$/.test(value)) ? (bounds as [string, string]) : null;
  }

  /** The columns as they really are in the target, whoever created it. */
  private async describeColumns(): Promise<void> {
    const { target, options } = this.context;
    const { type } = target.connection;
    const existing = new Map((await columnsOf(target, this.table.target)).map((column) => [column.name, column]));
    if (existing.size === 0) throw new Error(`Table ${this.table.target} was not found in the target.`);
    const used = included(this.table);
    this.targetColumns = used.map((column) => {
      const found = existing.get(column.target);
      if (!found) throw new Error(`Column ${column.target} was not found in ${this.table.target}.`);
      return { name: column.target, dataType: found.dataType, type: parseType(type, found.dataType), key: false };
    });
    const keys = [...existing.values()].filter((column) => column.isPrimaryKey).map((column) => column.name);
    // A new number does not tell whether the row is there already.
    const names = new Set(used.filter((column) => !column.sequence).map((column) => column.target));
    const unique = keys.length ? [keys] : (await indexesOf(target, this.table.target)).filter((index) => index.unique).map((index) => index.columns);
    const key = type === 'clickhouse' ? undefined : unique.find((columns) => columns.length > 0 && columns.every((name) => names.has(name)));
    for (const column of this.targetColumns) column.key = key?.includes(column.name) ?? false;
    this.state.targetKey = key !== undefined;
    if (options.writeMode !== 'insert' && !key) throw new Error(`${this.table.target} has no key in the target that is filled from the source: rows that are there already cannot be ${options.writeMode === 'skip' ? 'skipped' : 'updated'}.`);
    const convertOptions = (column: string) => ({ trimChar: options.trimChar, target: type, nullable: existing.get(column)!.nullable });
    this.cells = used.map((column, index) => cellOf(this.selection.origins[index], this.targetColumns[index].type, convertOptions(column.target)));
    this.sequences = this.selection.origins.flatMap((origin, index) =>
      origin.from === 'sequence' ? [{ index, name: origin.name, convert: (value: string) => fixedValue(value, this.targetColumns[index].type, convertOptions(used[index].target)) }] : [],
    );
    this.lookups = [];
    for (const [index, origin] of this.selection.origins.entries()) {
      if (origin.from !== 'lookup') continue;
      const { target: column, lookup: wanted } = used[index];
      const lookup = await Lookup.open(target, wanted!);
      this.lookups.push({ index, column, cell: origin.index, lookup, convert: converter(lookup.type, this.targetColumns[index].type, convertOptions(column)) });
    }
  }

  // -------------------------------------------------------------------------
  // The rows
  // -------------------------------------------------------------------------

  private async copy(resumed: boolean): Promise<void> {
    const { source, options } = this.context;
    if (this.state.key) {
      const open = this.state.parts.filter((part) => part.state !== 'done');
      let lanes = Math.max(1, Math.min(open.length, this.context.target.bulk.parallelWrites ? options.parallel : 1));
      const failures: unknown[] = [];
      let finished = 0;
      const work = async () => {
        const reader = await this.openReader();
        try {
          for (let part = open.shift(); part && failures.length === 0; part = open.shift()) {
            const before = part.state;
            // Rows after the last saved state may be in the target already.
            const mode = resumed && part.state === 'started' && this.state.targetKey && options.writeMode === 'insert' ? 'skip' : options.writeMode;
            part.state = 'started';
            this.context.save(true);
            try {
              await this.copyRows(reader, sourceSelect(source, this.table, this.selection.expressions, { key: this.state.key!, range: part.range!, after: part.last }), mode, 1, part);
            } catch (error) {
              if (error instanceof NotOpenedError) {
                // None of its rows were written: another lane takes it.
                part.state = before;
                open.unshift(part);
              }
              throw error;
            }
            part.state = 'done';
            finished++;
            this.updateFraction();
          }
        } finally {
          await this.closeReader(reader);
        }
      };
      while (open.length) {
        const [had, tried] = [finished, lanes];
        const refused: NotOpenedError[] = [];
        await Promise.all(
          Array.from({ length: tried }, () =>
            work().catch((error: unknown) => {
              if (!(error instanceof NotOpenedError)) return void failures.push(error);
              refused.push(error);
              if (refused.length < tried) this.warnFewer(tried - refused.length, error);
            }),
          ),
        );
        if (failures.length) throw failures[0];
        if (!open.length || !refused.length) continue;
        // Parts were given back after the other lanes had ended, or no lane got both of its connections: readers may have taken those the writers needed.
        if (finished === had && tried === 1) throw refused[0].reason;
        lanes = Math.max(1, finished === had ? Math.floor(tried / 2) : tried - refused.length);
        this.warnFewer(lanes, refused[0]);
        await wait(500);
        this.assertRunning();
      }
      return;
    }

    const [part] = this.state.parts;
    const again = part.state === 'started' && options.writeMode === 'insert';
    part.state = 'started';
    this.context.save(true);
    const reader = await this.openReader();
    try {
      await this.copyRows(reader, sourceSelect(source, this.table, this.selection.expressions), again ? 'skip' : options.writeMode, this.context.target.bulk.parallelWrites ? options.parallel : 1, null);
    } finally {
      await this.closeReader(reader);
    }
    part.state = 'done';
  }

  private warnFewer(left: number, error: NotOpenedError): void {
    const { progress } = this;
    progress.warnings = [...progress.warnings.filter((warning) => !warning.startsWith(FEWER)), `${FEWER}, so the copy goes on with ${left} per side: ${error.message}`];
  }

  private async openReader(): Promise<BulkReader> {
    const { source, target, options, readers } = this.context;
    this.assertRunning();
    const watched = this.context.monitor.open('source', this.progress.source);
    try {
      const reader = await source.bulk.openReader(source.connection, source.password, {
        readUncommitted: options.readUncommitted,
        sameDatabase: source.connection.type === target.connection.type && source.connection.database === target.connection.database,
      });
      watched.session = reader.session ?? null;
      watched.is('waiting');
      this.watched.set(reader, watched);
      readers.add(reader);
      return reader;
    } catch (error) {
      watched.closed();
      throw new NotOpenedError(error);
    }
  }

  private async closeReader(reader: BulkReader): Promise<void> {
    this.context.readers.delete(reader);
    await reader.close().catch(() => undefined);
    this.watched.get(reader)?.closed();
    this.watched.delete(reader);
  }

  /** Reads a query and writes its rows, both at the same time. */
  private async copyRows(reader: BulkReader, sql: string, mode: MigrationOptions['writeMode'], writers: number, part: CopyPart | null): Promise<void> {
    const { target, monitor } = this.context;
    const source = this.watched.get(reader);
    const queue = new BatchQueue(writers + 1);
    // Asking for the numbers takes round trips, which cost most over a slow network.
    const inline = mode === 'insert' && this.sequences.length > 0 ? target.bulk.nextValue : undefined;
    const columns = this.targetColumns.map((column, index) => {
      const sequence = inline && this.sequences.find((item) => item.index === index);
      return sequence ? { ...column, value: inline(tableRef(target, sequence.name)) } : column;
    });
    const bulkTarget: BulkTarget = { schema: target.schema, table: this.table.target, columns, mode };
    let read = 0;
    let unopened = 0;

    const readRows = async () => {
      source?.is('reading');
      try {
        for await (const batch of reader.read(sql, this.limits)) {
          this.assertRunning();
          this.progress.read += batch.length;
          read += batch.length;
          monitor.batch(batch);
          if (source) source.rows += batch.length;
          source?.is('waiting');
          await queue.put(batch);
          source?.is('reading');
        }
      } finally {
        source?.is('waiting');
      }
      queue.end();
    };
    const write = async () => {
      let writer: BulkWriter | null = null;
      let watched: WatchedConnection | null = null;
      try {
        for (let batch = await queue.take(); batch; batch = await queue.take()) {
          this.assertRunning();
          // Opened with the first rows: most parts of a filtered table may be empty.
          watched ??= monitor.open('target', this.table.target);
          try {
            writer ??= await target.bulk.openWriter(target.connection, target.password, bulkTarget);
          } catch (error) {
            const failure = new NotOpenedError(error);
            if (++unopened >= writers) throw failure;
            // The other writers take its rows.
            queue.putBack(batch);
            this.warnFewer(writers - unopened, failure);
            return;
          }
          watched.session = writer.session ?? null;
          watched.is('writing');
          await this.writeBatch(writer, batch, part, !inline);
          watched.rows += batch.length;
          monitor.wrote(batch.length);
          watched.is('pausing');
          await this.context.pace(batch.length);
          watched.is('waiting');
        }
      } finally {
        await writer?.close().catch(() => undefined);
        watched?.closed();
      }
    };
    // One that fails stops the other; both have ended when this returns.
    const guarded = [readRows(), ...Array.from({ length: writers }, write)].map((work) =>
      work.catch((error: unknown) => {
        queue.fail(error);
        throw error;
      }),
    );
    const results = await Promise.allSettled(guarded);
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      // The part is read again from its beginning.
      if (part && failed.reason instanceof NotOpenedError) this.progress.read -= read;
      throw failed.reason;
    }
    // Given back when the other writers had ended already.
    if (queue.left) {
      unopened = writers - 1;
      await write();
    }
  }

  private async writeBatch(writer: BulkWriter, batch: CellValue[][], part: CopyPart | null, numbered: boolean): Promise<void> {
    const width = this.selection.expressions.length;
    const rows: CellValue[][] = [];
    // Key of each converted row, to know how far the target is when a later one fails.
    const keys: string[] = [];
    const flush = async () => {
      if (rows.length === 0) return;
      await this.writeRows(writer, rows.splice(0), keys.splice(0), part);
    };
    const numbers: string[][] = [];
    const sequences = numbered ? this.sequences : [];
    for (const { name } of sequences) numbers.push(await nextValues(this.context.target, name, batch.length));
    const found: Array<Array<CellValue | Error>> = [];
    for (const { cell, lookup } of this.lookups) found.push(await lookup.find(batch.map((row) => row[cell])));
    for (const [position, row] of batch.entries()) {
      let converted: CellValue[];
      try {
        converted = this.cells.map((cell) => cell(row));
        sequences.forEach(({ index, convert }, which) => (converted[index] = convert(numbers[which][position])));
        this.lookups.forEach(({ index, column, convert }, which) => {
          const value = found[which][position];
          if (value instanceof Error) throw new Error(`${column}: ${value.message}`);
          converted[index] = convert(value);
        });
      } catch (error) {
        await flush();
        this.reject(this.selection.origins.map((origin) => (origin.from === 'cell' ? row[origin.index] : null)), error);
        if (part) part.last = String(row[width]);
        continue;
      }
      rows.push(converted);
      if (part) keys.push(String(row[width]));
    }
    await flush();
    if (part) this.updateFraction();
    this.context.save(!this.state.targetKey && part !== null);
  }

  /** Writes the rows; when the database refuses them, finds the ones it refuses by halving. */
  private async writeRows(writer: BulkWriter, rows: CellValue[][], keys: string[], part: CopyPart | null, attempt = 0): Promise<void> {
    const saved = (count: number, affected: number) => {
      this.progress.written += affected;
      this.progress.skipped += count - affected;
      if (part && count > 0) part.last = keys[count - 1];
      this.context.onWritten(affected);
    };
    try {
      saved(rows.length, Math.min(rows.length, await writer.write(rows)));
    } catch (error) {
      if (error instanceof PartialWriteError) {
        saved(error.saved, error.saved);
        if (error.saved >= rows.length) return;
        this.reject(rows[error.saved], error);
        if (part) part.last = keys[error.saved];
        const rest = error.saved + 1;
        if (rest < rows.length) await this.writeRows(writer, rows.slice(rest), keys.slice(rest), part);
        return;
      }
      if (isConnectionLost(error)) throw error;
      if (TRANSIENT.test(errorText(error)) && attempt < RETRIES) {
        this.context.monitor.stats.retries++;
        await wait(200 * 2 ** attempt);
        this.assertRunning();
        await this.writeRows(writer, rows, keys, part, attempt + 1);
        return;
      }
      if (rows.length === 1) {
        this.reject(rows[0], error);
        if (part) part.last = keys[0];
        return;
      }
      const half = Math.ceil(rows.length / 2);
      await this.writeRows(writer, rows.slice(0, half), keys.slice(0, half), part);
      await this.writeRows(writer, rows.slice(half), keys.slice(half), part);
    }
  }

  private reject(row: CellValue[], error: unknown): void {
    const { progress, table } = this;
    const { maxErrors } = this.context.options;
    const used = included(table);
    const shown = used.map((column, index) => ({ column, value: row[index] })).filter(({ column }, index) => !column.sequence && (used.some((item) => item.key && !item.sequence) ? column.key : index < 4));
    const text = shown.map(({ column, value }) => `${column.target} = ${value === null ? 'NULL' : Buffer.isBuffer(value) ? `${value.length} bytes` : String(value).slice(0, 80)}`).join(', ');
    const entry = { message: errorText(error), row: text };
    if (progress.errors.length < KEPT_ERRORS) progress.errors.push(entry);
    if (progress.rejected >= maxErrors) {
      throw new Error(maxErrors === 0 ? `${entry.message} (row: ${text})` : `More than ${maxErrors} rows were rejected. The last one: ${entry.message} (row: ${text})`);
    }
    progress.rejected++;
  }

  private updateFraction(): void {
    const { parts } = this.state;
    let done = 0;
    for (const { range, last, state } of parts) {
      if (state === 'done') done++;
      else if (range && last !== null) {
        const width = Number(range.to) - Number(range.from);
        done += Math.min(1, Math.max(0, (Number(last) - Number(range.from)) / width));
      }
    }
    this.progress.fraction = done / parts.length;
  }

  // -------------------------------------------------------------------------
  // After the rows
  // -------------------------------------------------------------------------

  private async finish(): Promise<void> {
    const { target, source, options } = this.context;
    const { progress, table } = this;
    if (table.after.length) {
      for (const [index, statement] of table.after.entries()) {
        this.assertRunning();
        this.context.monitor.step = `Creating index ${index + 1} of ${table.after.length} on ${table.target}`;
        if (!statement.trim()) continue;
        try {
          await runStatement(target, statement.trim().replace(/;+$/, ''));
        } catch (error) {
          // The rows are there: an index can be created later.
          progress.warnings.push(`${statement.trim().split('\n')[0].slice(0, 200)}: ${errorText(error)}`);
        }
      }
    }
    if (!options.verify) return;
    this.assertRunning();
    this.context.monitor.step = `Counting the rows of ${table.target}`;
    try {
      const count = async (side: Endpoint, sql: string) => Number((await rowsOf(side, sql))[0]?.n);
      [progress.sourceCount, progress.targetCount] = await Promise.all([
        count(source, countSql(source, table)),
        count(target, `SELECT COUNT(*) AS n FROM ${tableRef(target, table.target)}`),
      ]);
      const missing = progress.sourceCount - progress.rejected - progress.targetCount;
      if (this.state.fresh ? missing !== 0 : missing > 0) {
        progress.warnings.push(`The source has ${progress.sourceCount} rows and the target ${progress.targetCount}. Rows may have been added or deleted during the copy.`);
      }
    } catch (error) {
      progress.warnings.push(`The rows could not be counted: ${errorText(error)}`);
    }
  }
}

