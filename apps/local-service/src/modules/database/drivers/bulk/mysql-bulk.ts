import type { Readable } from 'node:stream';
import { createConnection, type Connection, type ConnectionOptions } from 'mysql2/promise';

import type { ColumnType } from '../../migration/column-types';
import type { CellValue } from '../../migration/values';
import { mysqlDialect } from '../sql-dialects';
import { inBatches, insertSql, rowBytes, type BulkReader, type BulkTarget, type BulkWriter } from './bulk';

interface TypeCastField {
  type: string;
  string(encoding?: BufferEncoding): string | null;
  buffer(): Buffer | null;
}

/** MySQL writes only six digits of a FLOAT as text, but all of a DOUBLE. */
export const mysqlSelect = (expression: string, type: ColumnType) => (type.kind === 'float' && type.size === 32 ? `${expression} + 0e0` : expression);

/** JSON stays text, BIT becomes a number; decimals, large integers and dates are text by the options below. */
function cast(field: TypeCastField, next: () => unknown): unknown {
  if (field.type === 'JSON') return field.string('utf8');
  // mysql2 reads the text of a floating-point number with a wrong last digit at times.
  if (field.type === 'DOUBLE' || field.type === 'FLOAT') return field.string('ascii');
  if (field.type === 'BIT') {
    const bytes = field.buffer();
    return bytes && BigInt(`0x${bytes.toString('hex') || '0'}`).toString();
  }
  if (field.type === 'GEOMETRY') return field.buffer();
  return next();
}

async function connect(options: ConnectionOptions, settings: string): Promise<Connection> {
  const connection = await createConnection({
    ...options,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
    typeCast: cast as never,
  });
  connection.on('error', () => undefined);
  try {
    await connection.query(settings);
  } catch (error) {
    connection.destroy();
    throw error;
  }
  return connection;
}

export async function openMySqlReader(options: ConnectionOptions, kill: (threadId: number) => Promise<void>): Promise<BulkReader> {
  // The server waits this long while the other database is slow to write.
  const connection = await connect(options, 'SET SESSION net_write_timeout = 3600, wait_timeout = 28800');
  let reading = false;
  return {
    session: String(connection.threadId),
    async *read(sql, limits) {
      const core = (connection as unknown as { connection: { query(options: object): { stream(options: object): Readable } } }).connection;
      // Rows come as they are read: neither side keeps the whole result. InnoDB reads take no row locks.
      const stream = core.query({ sql, rowsAsArray: true }).stream({ highWaterMark: 1000 });
      reading = true;
      yield* inBatches(stream as AsyncIterable<CellValue[]>, limits);
      reading = false;
    },
    cancel: async () => {
      if (reading) await kill(connection.threadId);
    },
    close: async () => {
      // Rows that were not read would have to be received first.
      if (reading) connection.destroy();
      else await connection.end().catch(() => undefined);
    },
  };
}

export async function openMySqlWriter(options: ConnectionOptions, target: BulkTarget): Promise<BulkWriter> {
  const connection = await connect(
    options,
    // Strict: a value that does not fit is an error, never cut. 0 in an AUTO_INCREMENT column stays 0.
    "SET SESSION sql_mode = CONCAT(@@sql_mode, ',STRICT_ALL_TABLES,NO_AUTO_VALUE_ON_ZERO'), innodb_lock_wait_timeout = 60",
  );
  const [[limit]] = (await connection.query('SELECT @@max_allowed_packet AS size')) as unknown as [[{ size: number | string }]];
  // Escaping and hexadecimal can double the size of the values.
  const packet = Math.max(100_000, Math.min(Number(limit.size), 64_000_000) / 2.5);
  const sql = insertSql('mysql', mysqlDialect, target, target.columns.map(() => '?')).replace(/VALUES \(\?(?:, \?)*\)/, 'VALUES ?');

  return {
    session: String(connection.threadId),
    async write(rows) {
      const parts: CellValue[][][] = [[]];
      let bytes = 0;
      for (const row of rows) {
        const size = rowBytes(row) + row.length * 4;
        if (bytes + size > packet && parts.at(-1)!.length) {
          parts.push([]);
          bytes = 0;
        }
        parts.at(-1)!.push(row);
        bytes += size;
      }
      let affected = 0;
      await connection.beginTransaction();
      try {
        for (const part of parts) {
          const [result] = await connection.query(sql, [part]);
          affected += (result as { affectedRows: number }).affectedRows;
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      }
      // An updated row counts as two, one that was the same already as none.
      return target.mode === 'update' ? rows.length : affected;
    },
    close: () => connection.end().catch(() => undefined),
  };
}
