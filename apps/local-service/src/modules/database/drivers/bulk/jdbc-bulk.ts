import type { DatabaseType } from '@tiger-developer-platform/contracts';

import type { ColumnType } from '../../migration/column-types';
import type { CellValue } from '../../migration/values';
import type { SqlDialect } from '../database-driver.interface';
import { JdbcBridge, locateBridge } from '../jdbc/jdbc-bridge';
import { insertSql, PartialWriteError, type BulkAccess } from './bulk';

type OpenOptions = Parameters<JdbcBridge['open']>[0];

let shared: { bridge: JdbcBridge; users: number } | null = null;

/**
 * A Java process of its own for migrations, so they do not slow down browsing.
 * It runs in UTC: there is no hour that daylight saving time skips, which Java
 * would otherwise move.
 */
function useBridge(): { bridge: JdbcBridge; leave: () => void } {
  const used = (shared ??= { bridge: new JdbcBridge(() => locateBridge(), ['-Xmx1500m', '-Duser.timezone=UTC']), users: 0 });
  used.users++;
  let left = false;
  return {
    bridge: used.bridge,
    leave: () => {
      if (left) return;
      left = true;
      if (--used.users > 0) return;
      used.bridge.stop();
      if (shared === used) shared = null;
    },
  };
}

async function openSession(options: OpenOptions, isolation: string, readOnly: boolean) {
  const { bridge, leave } = useBridge();
  try {
    const { handle } = await bridge.open({ ...options, poolSize: 1 });
    const { session } = await bridge.request<{ session: string }>('bulkOpen', { handle, isolation, readOnly });
    return {
      bridge,
      session,
      close: async () => {
        try {
          await bridge.request('bulkClose', { session });
          await bridge.close(handle);
        } catch {
          // The process has ended.
        } finally {
          leave();
        }
      },
    };
  } catch (error) {
    leave();
    throw error;
  }
}

/** File that is not journaled: IBM i cannot write it in a transaction. */
const NOT_JOURNALED = /SQL7008|not valid for operation/i;

const decode = (row: unknown[]): CellValue[] =>
  row.map((value) => (typeof value === 'object' && value !== null ? Buffer.from((value as { b: string }).b, 'base64') : (value as CellValue)));

const encode = (value: CellValue) => (Buffer.isBuffer(value) ? { b: value.toString('base64') } : typeof value === 'bigint' ? value.toString() : value);

/** How the bridge sets a parameter of this type. */
function bindKind(database: DatabaseType, type: ColumnType): string {
  // SQLite's driver would store dates as milliseconds.
  if (database === 'sqlite' && ['date', 'time', 'timestamp', 'timestamptz'].includes(type.kind)) return 'string';
  if (database === 'postgresql' && ['uuid', 'json', 'xml'].includes(type.kind)) return 'other';
  return ['char', 'varchar', 'uuid', 'json', 'xml'].includes(type.kind) ? (type.kind === 'json' || type.kind === 'xml' ? 'text' : 'string') : type.kind;
}

/** Bulk access through a JDBC driver. `options` gives what the connection is opened with. */
export function jdbcBulk(
  database: DatabaseType,
  dialect: SqlDialect,
  options: (connection: Parameters<BulkAccess['openReader']>[0], password: string | null) => OpenOptions,
): BulkAccess {
  return {
    parallelWrites: database !== 'sqlite',
    ...(database === 'mssql' && { maxBatchRows: 4000 }),

    async openReader(connection, password, { readUncommitted }) {
      // IBM i reads without commitment control: no record is locked, as with green-screen queries.
      const isolation = database === 'db2i' ? 'none' : readUncommitted ? 'uncommitted' : 'default';
      const { bridge, session, close } = await openSession(options(connection, password), isolation, true);
      return {
        async *read(sql, limits) {
          await bridge.request('bulkRead', { session, sql, fetchSize: Math.min(limits.rows, 5000) });
          const fetch = () => bridge.request<{ rows: unknown[][]; done: boolean }>('bulkFetch', { session, maxRows: limits.rows, maxBytes: limits.bytes });
          while (true) {
            const { rows, done } = await fetch();
            if (rows.length) yield rows.map(decode);
            if (done) return;
          }
        },
        cancel: async () => {
          await bridge.request('bulkCancel', { session });
        },
        close,
      };
    },

    async openWriter(connection, password, target) {
      const sql = insertSql(database, dialect, target, target.columns.map(() => '?'));
      const kinds = target.columns.map((column) => bindKind(database, column.type));
      const { bridge, session, close } = await openSession(options(connection, password), database === 'db2i' ? 'uncommitted' : 'default', false);
      const send = (rows: CellValue[][]) =>
        bridge.request<{ affected?: number; saved?: number; error?: string }>('bulkWrite', { session, sql, kinds, rows: rows.map((row) => row.map(encode)) });
      return {
        async write(rows) {
          let result;
          try {
            result = await send(rows);
          } catch (error) {
            if (database !== 'db2i' || !NOT_JOURNALED.test((error as Error).message)) throw error;
            await bridge.request('bulkIsolation', { session, isolation: 'none' });
            result = await send(rows);
          }
          if (result.error !== undefined) throw new PartialWriteError(result.error, result.saved ?? 0);
          return target.mode === 'update' ? rows.length : (result.affected ?? rows.length);
        },
        close,
      };
    },
  };
}
