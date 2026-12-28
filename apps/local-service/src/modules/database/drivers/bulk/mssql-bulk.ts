import sql, { type config as MssqlConfig } from 'mssql';

import type { ColumnType } from '../../migration/column-types';
import type { CellValue } from '../../migration/values';
import { mssqlDialect } from '../sql-dialects';
import { insertSql, rowBytes, type BulkReader, type BulkTarget, type BulkWriter } from './bulk';

/** SQL Server locks the whole table once a statement holds about 5,000 locks. */
export const MSSQL_BATCH_ROWS = 4000;

/** The client library rounds decimals and dates: they are read as text. */
export function mssqlSelect(expression: string, type: ColumnType): string {
  if (type.unknown) return `CONVERT(nvarchar(max), ${expression})`;
  switch (type.kind) {
    case 'decimal':
      return type.size === undefined ? `CONVERT(varchar(60), ${expression})` : `CONVERT(varchar(60), CONVERT(decimal(${Math.min(type.size, 38)}, ${type.scale ?? 0}), ${expression}))`;
    case 'date':
      return `CONVERT(varchar(10), ${expression}, 23)`;
    case 'time':
      return `CONVERT(varchar(16), ${expression})`;
    case 'timestamp':
      return `CONVERT(varchar(27), CONVERT(datetime2(7), ${expression}), 121)`;
    case 'timestamptz':
      return `CONVERT(varchar(34), ${expression}, 121)`;
    default:
      return expression;
  }
}

async function connect(config: MssqlConfig): Promise<sql.ConnectionPool> {
  const pool = new sql.ConnectionPool({ ...config, requestTimeout: 0, options: { ...config.options, appName: 'Tiger Developer Platform (migration)' } });
  pool.on('error', () => undefined);
  await pool.connect();
  return pool;
}

interface DatabaseState {
  snapshot: number;
  committedSnapshot: boolean;
  level: number;
}

async function databaseState(pool: sql.ConnectionPool): Promise<DatabaseState> {
  const { recordset } = await pool
    .request()
    .query<DatabaseState>('SELECT snapshot_isolation_state AS snapshot, is_read_committed_snapshot_on AS committedSnapshot, compatibility_level AS level FROM sys.databases WHERE database_id = DB_ID()');
  return recordset[0];
}

export async function openMssqlReader(config: MssqlConfig, readUncommitted: boolean): Promise<BulkReader> {
  const pool = await connect(config);
  let isolation = 'READ COMMITTED';
  if (readUncommitted) isolation = 'READ UNCOMMITTED';
  else {
    try {
      // Row versions instead of shared locks, where the database keeps them.
      if ((await databaseState(pool)).snapshot === 1) isolation = 'SNAPSHOT';
    } catch {
      // Not visible to this login.
    }
  }
  let current: sql.Request | null = null;
  return {
    async *read(text, limits) {
      const request = pool.request();
      request.stream = true;
      request.arrayRowMode = true;
      current = request;
      let batch: CellValue[][] = [];
      let bytes = 0;
      const ready: CellValue[][][] = [];
      let done = false;
      let failure: Error | null = null;
      let wake: (() => void) | null = null;
      const signal = () => {
        wake?.();
        wake = null;
      };
      request.on('row', (row: CellValue[]) => {
        batch.push(row);
        bytes += rowBytes(row);
        if (batch.length < limits.rows && bytes < limits.bytes) return;
        ready.push(batch);
        batch = [];
        bytes = 0;
        // Reads on when the batches at hand are written.
        if (ready.length > 1) request.pause();
        signal();
      });
      request.on('error', (error: Error) => {
        failure ??= error;
        signal();
      });
      request.on('done', () => {
        done = true;
        signal();
      });
      void request.query(`SET TRANSACTION ISOLATION LEVEL ${isolation}; ${text}`);
      try {
        while (true) {
          if (failure) throw failure as Error;
          const next = ready.shift();
          if (next) {
            if (ready.length === 0) request.resume();
            yield next;
          } else if (done) {
            break;
          } else {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        }
        if (batch.length) yield batch;
      } finally {
        if (!done) request.cancel();
        current = null;
      }
    },
    cancel: async () => {
      current?.cancel();
    },
    close: () => pool.close().catch(() => undefined),
  };
}

/** The value of a JSON text column in the target's type. */
function fromText(expression: string, dataType: string, type: ColumnType): string {
  if (type.kind === 'binary') return `CONVERT(${/^(timestamp|rowversion|image)$/i.test(dataType) ? 'varbinary(max)' : dataType}, ${expression}, 2)`;
  if (['char', 'varchar', 'text', 'json'].includes(type.kind)) return expression;
  if (type.kind === 'timestamp' || type.kind === 'date') return `CONVERT(${dataType}, ${expression}, 121)`;
  return `CONVERT(${dataType}, ${expression})`;
}

/** Statement that inserts the rows of the JSON parameter @rows. */
export function mssqlInsert(target: BulkTarget, identity: boolean): string {
  const quote = mssqlDialect.quoteIdentifier;
  const table = `${quote(target.schema)}.${quote(target.table)}`;
  const names = target.columns.map((column) => quote(column.name));
  const keys = target.columns.filter((column) => column.key).map((column) => quote(column.name));
  const others = target.columns.filter((column) => !column.key).map((column) => quote(column.name));
  if (target.mode !== 'insert' && keys.length === 0) throw new Error(`${target.table} has no key to find existing rows with.`);
  const values = target.columns.map((column, index) => `${fromText(`j.c${index}`, column.dataType, column.type)} AS ${names[index]}`).join(', ');
  const rows = `SELECT ${values} FROM OPENJSON(@rows) WITH (${target.columns.map((_, index) => `c${index} nvarchar(max) '$[${index}]'`).join(', ')}) j`;
  const match = keys.map((name) => `t.${name} = s.${name}`).join(' AND ');
  const insert =
    target.mode === 'insert'
      ? `INSERT INTO ${table} (${names.join(', ')}) ${rows};`
      : [
          `SELECT * INTO #rows FROM (${rows}) r;`,
          ...(target.mode === 'update' && others.length ? [`UPDATE t SET ${others.map((name) => `t.${name} = s.${name}`).join(', ')} FROM ${table} t JOIN #rows s ON ${match};`] : []),
          `INSERT INTO ${table} (${names.join(', ')}) SELECT ${names.join(', ')} FROM #rows s WHERE NOT EXISTS (SELECT 1 FROM ${table} t WHERE ${match});`,
          'DROP TABLE #rows;',
        ].join('\n');
  return [
    'SET XACT_ABORT ON; SET LOCK_TIMEOUT 60000; BEGIN TRANSACTION;',
    ...(identity ? [`SET IDENTITY_INSERT ${table} ON;`] : []),
    insert,
    ...(identity ? [`SET IDENTITY_INSERT ${table} OFF;`] : []),
    'COMMIT;',
  ].join('\n');
}

export async function openMssqlWriter(config: MssqlConfig, target: BulkTarget): Promise<BulkWriter> {
  const pool = await connect(config);
  try {
    const quote = mssqlDialect.quoteIdentifier;
    const { recordset } = await pool
      .request()
      .input('table', sql.NVarChar, `${quote(target.schema)}.${quote(target.table)}`)
      .query<{ name: string }>('SELECT name FROM sys.identity_columns WHERE object_id = OBJECT_ID(@table)');
    const identity = recordset.some((column) => target.columns.some((item) => item.name === column.name));
    // OPENJSON needs the compatibility level of SQL Server 2016.
    const json = await databaseState(pool).then((state) => state.level >= 130, () => true);
    const text = json ? mssqlInsert(target, identity) : '';

    return {
      async write(rows) {
        if (!json) return writeRows(pool, target, rows, identity);
        const data = JSON.stringify(rows, (_key, value: unknown) => {
          // Buffers arrive here in their JSON form.
          const buffer = value as { type?: string; data?: number[] } | null;
          if (buffer && typeof buffer === 'object' && buffer.type === 'Buffer') return Buffer.from(buffer.data!).toString('hex');
          return typeof value === 'bigint' ? value.toString() : value;
        });
        const result = await pool.request().input('rows', sql.NVarChar(sql.MAX), data).query(text);
        const counts = result.rowsAffected;
        if (target.mode === 'insert') return rows.length;
        return target.mode === 'update' ? rows.length : counts.at(-1)!;
      },
      close: () => pool.close().catch(() => undefined),
    };
  } catch (error) {
    await pool.close().catch(() => undefined);
    throw error;
  }
}

/** Older compatibility levels: INSERT statements with parameters. */
async function writeRows(pool: sql.ConnectionPool, target: BulkTarget, rows: CellValue[][], identity: boolean): Promise<number> {
  const quote = mssqlDialect.quoteIdentifier;
  const table = `${quote(target.schema)}.${quote(target.table)}`;
  const transaction = pool.transaction();
  await transaction.begin();
  try {
    if (identity) await transaction.request().batch(`SET IDENTITY_INSERT ${table} ON`);
    const perStatement = target.mode === 'insert' ? Math.max(1, Math.min(1000, Math.floor(2000 / target.columns.length))) : 1;
    let affected = 0;
    for (let start = 0; start < rows.length; start += perStatement) {
      const part = rows.slice(start, start + perStatement);
      const request = transaction.request();
      const groups = part.map((row, rowIndex) =>
        row.map((value, index) => {
          const name = `p${rowIndex * row.length + index}`;
          const column = target.columns[index];
          request.input(name, sql.NVarChar(sql.MAX), Buffer.isBuffer(value) ? value.toString('hex') : value === null ? null : typeof value === 'boolean' ? String(Number(value)) : String(value));
          return fromText(`@${name}`, column.dataType, column.type);
        }),
      );
      const text = insertSql('mssql', mssqlDialect, target, groups[0]);
      const result = await request.query(target.mode === 'insert' ? `${text.slice(0, text.indexOf(' VALUES ('))} VALUES ${groups.map((group) => `(${group.join(', ')})`).join(', ')}` : text);
      affected += result.rowsAffected.reduce((sum, count) => sum + count, 0);
    }
    if (identity) await transaction.request().batch(`SET IDENTITY_INSERT ${table} OFF`);
    await transaction.commit();
    return affected;
  } catch (error) {
    await transaction.rollback().catch(() => undefined);
    throw error;
  }
}
