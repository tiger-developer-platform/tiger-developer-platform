import type { DatabaseType, MigrationOptions } from '@tiger-developer-platform/contracts';

import type { ConnectionProfile } from '../../connections/connections.service';
import type { ColumnType } from './column-types';
import type { CellValue } from './values';
import type { SqlDialect } from '../database-driver.interface';

/*
 * Reading and writing many rows, for data migrations. Every reader and writer
 * has a connection of its own, outside the pools used for browsing.
 */

export interface BatchLimits {
  rows: number;
  /** Approximate; a batch with large values has fewer rows. */
  bytes: number;
}

export interface BulkReader {
  /** Runs the query and reads its rows from a cursor, batch by batch. One query at a time. */
  read(sql: string, limits: BatchLimits): AsyncGenerator<CellValue[][]>;
  /** Interrupts a query that is running. */
  cancel(): Promise<void>;
  close(): Promise<void>;
  /** Number of the session in the database, for its administrator. */
  readonly session?: string | null;
}

export interface BulkColumn {
  name: string;
  /** Type as the target database writes it. */
  dataType: string;
  type: ColumnType;
  key: boolean;
  /** Expression the database computes the value with, instead of one from the rows; only where `nextValue` is there. */
  value?: string;
}

export interface BulkTarget {
  schema: string;
  table: string;
  columns: BulkColumn[];
  mode: MigrationOptions['writeMode'];
}

export interface BulkWriter {
  /**
   * Writes the rows in one short transaction and returns how many were
   * inserted or updated. When it throws, none of them is saved, except for a
   * PartialWriteError.
   */
  write(rows: CellValue[][]): Promise<number>;
  close(): Promise<void>;
  readonly session?: string | null;
}

/** The database has no transactions for this table: the first `saved` rows of the batch were saved. */
export class PartialWriteError extends Error {
  constructor(
    message: string,
    readonly saved: number,
  ) {
    super(message);
  }
}

export interface BulkAccess {
  /** Most rows per commit that take no lock on the whole table. */
  readonly maxBatchRows?: number;
  /** Whether several connections can write at the same time. */
  readonly parallelWrites: boolean;
  /** Expression that returns a column in the form of CellValue, where the client library would round or shift it. */
  select?(expression: string, type: ColumnType): string;
  /** The next number of a sequence, for the VALUES of a plain INSERT: saves asking for the numbers first. */
  readonly nextValue?: (sequence: string) => string;
  /** `sameDatabase`: the rows are written to the database they are read from. */
  openReader(connection: ConnectionProfile, password: string | null, options: { readUncommitted: boolean; sameDatabase?: boolean }): Promise<BulkReader>;
  openWriter(connection: ConnectionProfile, password: string | null, target: BulkTarget): Promise<BulkWriter>;
}

/** Approximate size of a row in memory. */
export function rowBytes(row: CellValue[]): number {
  let bytes = 0;
  for (const value of row) bytes += typeof value === 'string' || Buffer.isBuffer(value) ? value.length : 8;
  return bytes;
}

/** Rows asked for before their size is known: they may be megabytes each. */
export const FIRST_FETCH = 20;

/** Rows to ask for next, so that a batch stays near the size limit. */
export function nextFetch(rows: CellValue[][], limits: BatchLimits): number {
  if (rows.length === 0) return limits.rows;
  let bytes = 0;
  for (const row of rows) bytes += rowBytes(row);
  return Math.max(1, Math.min(limits.rows, rows.length * 20, Math.floor((limits.bytes * rows.length) / Math.max(1, bytes))));
}

/** Groups a stream of rows into batches. */
export async function* inBatches(rows: AsyncIterable<CellValue[]>, limits: BatchLimits): AsyncGenerator<CellValue[][]> {
  let batch: CellValue[][] = [];
  let bytes = 0;
  for await (const row of rows) {
    batch.push(row);
    bytes += rowBytes(row);
    if (batch.length >= limits.rows || bytes >= limits.bytes) {
      yield batch;
      batch = [];
      bytes = 0;
    }
  }
  if (batch.length) yield batch;
}

/** INSERT of one row with parameters, in the form that leaves or overwrites rows whose key is there. */
export function insertSql(database: DatabaseType, dialect: SqlDialect, target: BulkTarget, placeholders: string[]): string {
  const quote = dialect.quoteIdentifier;
  const table = `${quote(target.schema)}.${quote(target.table)}`;
  const names = target.columns.map((column) => quote(column.name));
  const plain = `INSERT INTO ${table} (${names.join(', ')}) VALUES (${placeholders.join(', ')})`;
  if (target.mode === 'insert') return plain;

  const keys = target.columns.filter((column) => column.key).map((column) => quote(column.name));
  if (keys.length === 0) throw new Error(`${target.table} has no key to find existing rows with.`);
  const others = target.columns.filter((column) => !column.key).map((column) => quote(column.name));
  const update = target.mode === 'update' && others.length > 0;

  if (database === 'mysql' || database === 'mariadb') {
    return `${plain} ON DUPLICATE KEY UPDATE ${update ? others.map((name) => `${name} = VALUES(${name})`).join(', ') : `${keys[0]} = ${table}.${keys[0]}`}`;
  }
  if (database === 'postgresql' || database === 'sqlite') {
    return `${plain} ON CONFLICT (${keys.join(', ')}) DO ${update ? `UPDATE SET ${others.map((name) => `${name} = excluded.${name}`).join(', ')}` : 'NOTHING'}`;
  }
  if (database === 'clickhouse') throw new Error('ClickHouse tables have no unique keys: existing rows cannot be found.');

  const row =
    database === 'oracle'
      ? `(SELECT ${placeholders.map((value, index) => `${value} AS ${names[index]}`).join(', ')} FROM DUAL) s`
      : `(VALUES (${placeholders.map((value, index) => (database === 'mssql' ? value : `CAST(${value} AS ${target.columns[index].dataType})`)).join(', ')})) AS s (${names.join(', ')})`;
  return [
    `MERGE INTO ${table} t USING ${row} ON (${keys.map((name) => `t.${name} = s.${name}`).join(' AND ')})`,
    ...(update ? [`WHEN MATCHED THEN UPDATE SET ${others.map((name) => `t.${name} = s.${name}`).join(', ')}`] : []),
    `WHEN NOT MATCHED THEN INSERT (${names.join(', ')}) VALUES (${names.map((name) => `s.${name}`).join(', ')})${database === 'mssql' ? ';' : ''}`,
  ].join(' ');
}
