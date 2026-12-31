import Database from 'better-sqlite3';

import type { CellValue } from './values';
import { sqliteDialect } from '../sql-dialects';
import { insertSql, rowBytes, type BulkReader, type BulkTarget, type BulkWriter } from './bulk';

/** better-sqlite3 is synchronous: other work of the service runs between the batches. */
const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * `aside`: a statement being read keeps the file from being written, so for a copy within one file
 * its rows are put into a temporary table first.
 */
export function openSqliteReader(file: string, aside = false): BulkReader {
  const database = new Database(file, { readonly: true, fileMustExist: true, timeout: 60_000 });
  return {
    async *read(sql, limits) {
      if (aside) {
        database.exec('DROP TABLE IF EXISTS temp.tdp_rows');
        database.exec(`CREATE TEMP TABLE tdp_rows AS ${sql}`);
      }
      const rows = database.prepare(aside ? 'SELECT * FROM temp.tdp_rows ORDER BY rowid' : sql).raw().safeIntegers().iterate() as IterableIterator<CellValue[]>;
      try {
        for (let done = false; !done; ) {
          const batch: CellValue[][] = [];
          for (let bytes = 0; batch.length < limits.rows && bytes < limits.bytes; ) {
            const next = rows.next();
            if (next.done) {
              done = true;
              break;
            }
            batch.push(next.value);
            bytes += rowBytes(next.value);
          }
          if (batch.length) yield batch;
          await pause();
        }
      } finally {
        rows.return?.();
      }
    },
    cancel: async () => undefined,
    close: async () => {
      database.close();
    },
  };
}

export function openSqliteWriter(file: string, target: BulkTarget): BulkWriter {
  const database = new Database(file, { fileMustExist: true, timeout: 60_000 });
  try {
    const statement = database.prepare(insertSql('sqlite', sqliteDialect, target, target.columns.map(() => '?')));
    // Text goes into a number column as text, unless it is a number for SQLite.
    const values = (row: CellValue[]) => row.map((value) => (typeof value === 'boolean' ? Number(value) : value));
    const writeAll = database.transaction((rows: CellValue[][]) => {
      let affected = 0;
      for (const row of rows) affected += statement.run(...values(row)).changes;
      return affected;
    });
    return {
      write: async (rows) => {
        const affected = writeAll.immediate(rows);
        await pause();
        return affected;
      },
      close: async () => {
        database.close();
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
