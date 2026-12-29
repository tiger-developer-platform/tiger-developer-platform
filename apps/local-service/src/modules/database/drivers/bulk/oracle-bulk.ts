import oracledb from 'oracledb';
import type { BindDefinition, Connection } from 'oracledb';

import type { ColumnType } from '../../migration/column-types';
import type { CellValue } from '../../migration/values';
import { oracleDialect } from '../sql-dialects';
import { FIRST_FETCH, insertSql, nextFetch, type BulkReader, type BulkTarget, type BulkWriter } from './bulk';

const DATE_TIME = 'YYYY-MM-DD HH24:MI:SS';
/** Longest text or bytes sent as a plain value; longer ones are sent as a LOB. */
const MAX_PLAIN = 32_767;

async function connect(attributes: oracledb.ConnectionAttributes): Promise<Connection> {
  const connection = await oracledb.getConnection(attributes);
  try {
    // Numbers are sent as text: "," must not be the decimal point, as it is in Turkey.
    await connection.execute(`ALTER SESSION SET NLS_NUMERIC_CHARACTERS = '.,'`);
    connection.module = 'Tiger Developer Platform migration';
    return connection;
  } catch (error) {
    await connection.close().catch(() => undefined);
    throw error;
  }
}

/** The session's SID; needs no privilege, unlike V$SESSION. */
async function sessionOf(connection: Connection): Promise<string | null> {
  try {
    const { rows } = await connection.execute<string[]>(`SELECT SYS_CONTEXT('USERENV', 'SID') FROM DUAL`, [], { outFormat: oracledb.OUT_FORMAT_ARRAY });
    return rows?.[0]?.[0] ?? null;
  } catch {
    return null;
  }
}

/** Dates as text, so that they are not converted to this computer's time zone. */
export function oracleSelect(expression: string, type: ColumnType): string {
  if (type.kind === 'timestamp') return `TO_CHAR(${expression}, '${DATE_TIME}${type.scale ? '.FF9' : ''}')`;
  if (type.kind === 'timestamptz') return `TO_CHAR(${expression}, '${DATE_TIME}.FF9 TZH:TZM')`;
  if (type.kind === 'xml') return `XMLSERIALIZE(CONTENT ${expression} AS CLOB)`;
  if (type.unknown) return `TO_CHAR(${expression})`;
  return expression;
}

export async function openOracleReader(attributes: oracledb.ConnectionAttributes): Promise<BulkReader> {
  const connection = await connect(attributes);
  const session = await sessionOf(connection);
  return {
    session,
    async *read(sql, limits) {
      // Oracle's readers take no locks, and see the data as it was when the query started.
      const size = Math.min(limits.rows, 5000);
      const { resultSet } = await connection.execute<CellValue[]>(sql, [], {
        resultSet: true,
        outFormat: oracledb.OUT_FORMAT_ARRAY,
        fetchArraySize: Math.min(size, 2000),
        fetchTypeHandler: (column) => {
          if (column.dbType === oracledb.DB_TYPE_NUMBER) return { type: oracledb.STRING };
          if (column.dbType === oracledb.DB_TYPE_BLOB) return { type: oracledb.BUFFER };
          if (column.dbType === oracledb.DB_TYPE_CLOB || column.dbType === oracledb.DB_TYPE_NCLOB) return { type: oracledb.STRING };
          return undefined;
        },
      });
      try {
        for (let count = Math.min(size, FIRST_FETCH); ; ) {
          const rows = await resultSet!.getRows(count);
          if (rows.length) yield rows;
          if (rows.length < count) break;
          count = nextFetch(rows, { ...limits, rows: size });
        }
      } finally {
        await resultSet!.close().catch(() => undefined);
      }
    },
    cancel: () => connection.break(),
    close: () => connection.close().catch(() => undefined),
  };
}

/** Parameter with the conversion to the column's type. */
export function oraclePlaceholder(type: ColumnType, index: number): string {
  const name = `:${index}`;
  if (type.kind === 'timestamp') return type.scale === 0 ? `TO_DATE(${name}, '${DATE_TIME}')` : `TO_TIMESTAMP(${name}, '${DATE_TIME}.FF9')`;
  if (type.kind === 'timestamptz') return `TO_TIMESTAMP_TZ(${name}, '${DATE_TIME}.FF9TZH:TZM')`;
  return name;
}

/** Values in the form of the placeholders above. */
export function oracleValue(type: ColumnType, value: CellValue): string | Buffer | null {
  if (value === null || Buffer.isBuffer(value)) return value;
  const text = typeof value === 'boolean' ? String(Number(value)) : String(value);
  const withFraction = type.kind === 'timestamptz' || (type.kind === 'timestamp' && type.scale !== 0);
  return withFraction ? text.replace(/^(\d+-\d\d-\d\d \d\d:\d\d:\d\d)(?!\.)/, '$1.0') : text;
}

/** The INSERT or MERGE, and the columns whose values are sent with it. */
export function oracleInsert(target: BulkTarget): { sql: string; sent: number[] } {
  const sent: number[] = [];
  const placeholders = target.columns.map((column, index) => {
    if (column.value !== undefined) return column.value;
    sent.push(index);
    return oraclePlaceholder(column.type, sent.length);
  });
  return { sql: insertSql('oracle', oracleDialect, target, placeholders), sent };
}

export async function openOracleWriter(attributes: oracledb.ConnectionAttributes, target: BulkTarget): Promise<BulkWriter> {
  const connection = await connect(attributes);
  let sql: string;
  let sent: number[];
  try {
    ({ sql, sent } = oracleInsert(target));
  } catch (error) {
    await connection.close().catch(() => undefined);
    throw error;
  }
  const session = await sessionOf(connection);
  return {
    session,
    async write(rows) {
      const columns = sent.map((index) => target.columns[index]);
      const sizes = columns.map(() => 1);
      const binds = rows.map((row) =>
        columns.map((column, index) => {
          const bind = oracleValue(column.type, row[sent[index]]);
          if (bind !== null) sizes[index] = Math.max(sizes[index], Buffer.byteLength(bind as string));
          return bind;
        }),
      );
      const bindDefs: BindDefinition[] = columns.map((column, index) => {
        const bytes = column.type.kind === 'binary';
        if (sizes[index] > MAX_PLAIN) return { type: bytes ? oracledb.DB_TYPE_BLOB : oracledb.DB_TYPE_CLOB };
        return { type: bytes ? oracledb.BUFFER : oracledb.STRING, maxSize: sizes[index] };
      });
      try {
        // One round trip for the batch. Not a direct-path insert: that would lock the whole table.
        const result = await connection.executeMany(sql, binds, { bindDefs, autoCommit: true });
        return result.rowsAffected ?? rows.length;
      } catch (error) {
        await connection.rollback().catch(() => undefined);
        throw error;
      }
    },
    close: () => connection.close().catch(() => undefined),
  };
}
