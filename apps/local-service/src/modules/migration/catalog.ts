import type { DatabaseColumn, DatabaseIndex, MigrationTable } from '@tiger-developer-platform/contracts';

import type { ConnectionContext } from '../database/drivers/connection-context.service';
import type { BulkAccess } from '../database/drivers/bulk/bulk';
import { parseType } from '../database/drivers/bulk/column-types';
import { createTableDdl } from './target-ddl';

/** One side of a migration. */
export interface Endpoint extends ConnectionContext {
  schema: string;
  bulk: BulkAccess;
}

export interface CatalogColumn extends DatabaseColumn {
  /** The database computes the value: it cannot be written. */
  generated: boolean;
  /** Rows without a value get the next number. */
  numbered: boolean;
}

const QUERY = { maxRows: 100_000, timeoutMs: 60_000 };
/** Statements that build or empty tables may take hours on large ones. */
const DDL_TIMEOUT_MS = 12 * 3_600_000;

export const tableRef = ({ driver, schema }: Endpoint, table: string) => `${driver.dialect.quoteIdentifier(schema)}.${driver.dialect.quoteIdentifier(table)}`;

export async function rowsOf(side: Endpoint, sql: string, parameters: unknown[] = [], fetchSize?: number): Promise<Array<Record<string, unknown>>> {
  const { rows } = await side.driver.executeQuery(side.connection, side.password, sql, parameters, { ...QUERY, ...(fetchSize && { fetchSize }) });
  // Oracle, Db2 and IBM i return the names in upper case.
  return rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name.toLowerCase(), value])));
}

/** Creates a table of the target: with the user's statement, or from its columns. */
export async function createTable(side: Endpoint, table: MigrationTable): Promise<void> {
  await runStatement(side, table.ddl?.trim() ? table.ddl.trim().replace(/;+$/, '') : createTableDdl(side.connection.type, side.driver.dialect, side.schema, table.target, table.columns));
}

export async function runStatement(side: Endpoint, sql: string): Promise<void> {
  await side.driver.executeQuery(side.connection, side.password, sql, [], { maxRows: 1, timeoutMs: DDL_TIMEOUT_MS });
}

const placeholders = (side: Endpoint) => [side.driver.dialect.placeholder(1), side.driver.dialect.placeholder(2)];

/** What the drivers' column lists leave out: exact types and computed columns. */
async function columnDetails(side: Endpoint, table: string): Promise<Array<Record<string, unknown>>> {
  const [first, second] = placeholders(side);
  const values = [side.schema, table];
  switch (side.connection.type) {
    case 'postgresql':
      return rowsOf(
        side,
        `SELECT a.attname AS name, a.attgenerated <> '' AS generated, a.attidentity <> '' AS numbered,
                CASE t.typtype WHEN 'd' THEN format_type(t.typbasetype, t.typtypmod) WHEN 'e' THEN 'character varying(255)' ELSE format_type(a.atttypid, a.atttypmod) END AS type
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_type t ON t.oid = a.atttypid
         WHERE n.nspname = ${first} AND c.relname = ${second} AND a.attnum > 0 AND NOT a.attisdropped`,
        values,
      );
    case 'oracle':
      return rowsOf(
        side,
        `SELECT column_name AS name, CASE WHEN virtual_column = 'YES' THEN 1 ELSE 0 END AS generated,
                CASE WHEN data_type = 'RAW' THEN 'RAW(' || data_length || ')' END AS type
         FROM all_tab_cols WHERE owner = ${first} AND table_name = ${second} AND hidden_column = 'NO'`,
        values,
      );
    case 'mssql':
      return rowsOf(
        side,
        `SELECT c.name, CASE WHEN c.is_computed = 1 OR t.name = 'timestamp' THEN 1 ELSE 0 END AS generated, CAST(c.is_identity AS int) AS numbered,
                CASE WHEN t.name IN ('datetime2', 'datetimeoffset', 'time') THEN t.name + '(' + CAST(c.scale AS varchar(3)) + ')' END AS type
         FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.system_type_id
         JOIN sys.objects o ON o.object_id = c.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id
         WHERE s.name = ${first} AND o.name = ${second}`,
        values,
      );
    case 'mysql':
    case 'mariadb':
      return rowsOf(
        side,
        `SELECT COLUMN_NAME AS name, NULL AS type, (EXTRA LIKE '%VIRTUAL%' OR EXTRA LIKE '%STORED%') AS \`generated\`, EXTRA LIKE '%auto_increment%' AS numbered
         FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${first} AND TABLE_NAME = ${second}`,
        values,
      );
    case 'db2':
      return rowsOf(side, `SELECT COLNAME AS "name", CASE WHEN IDENTITY = 'Y' THEN 1 ELSE 0 END AS "numbered" FROM SYSCAT.COLUMNS WHERE TABSCHEMA = ${first} AND TABNAME = ${second}`, values);
    case 'db2i':
      return rowsOf(side, `SELECT COLUMN_NAME AS "name", CASE WHEN IS_IDENTITY = 'YES' THEN 1 ELSE 0 END AS "numbered" FROM QSYS2.SYSCOLUMNS WHERE TABLE_SCHEMA = ${first} AND TABLE_NAME = ${second}`, values);
    default:
      return [];
  }
}

const isSet = (value: unknown) => value === true || Number(value ?? 0) === 1;
/** Defaults that take a sequence; Oracle shows its identity columns this way too. */
const SEQUENCE_DEFAULT = /\bnextval\b|\bnext value for\b/i;

export async function columnsOf(side: Endpoint, table: string): Promise<CatalogColumn[]> {
  const columns = await side.driver.getColumns(side.connection, side.password, side.schema, table);
  // Only makes the types more exact; without it the driver's are used.
  const details = new Map((await columnDetails(side, table).catch(() => [])).map((row) => [String(row.name), row]));
  // SQLite numbers the rows of a table whose only key column is an INTEGER.
  const rowId = side.connection.type === 'sqlite' && columns.filter((column) => column.isPrimaryKey).length === 1;
  return columns.map((column) => {
    const detail = details.get(column.name);
    return {
      ...column,
      dataType: detail?.type ? String(detail.type) : column.dataType,
      generated: isSet(detail?.generated),
      numbered: isSet(detail?.numbered) || SEQUENCE_DEFAULT.test(column.defaultValue ?? '') || (rowId && column.isPrimaryKey && /^integer$/i.test(column.dataType)),
    };
  });
}

export const indexesOf = (side: Endpoint, table: string): Promise<DatabaseIndex[]> =>
  side.driver.getIndexes(side.connection, side.password, side.schema, table).catch(() => []);

/** Number of rows from the database's statistics, without reading the table. */
export async function estimateRows(side: Endpoint, table: string): Promise<number | null> {
  const [first, second] = placeholders(side);
  const queries: Partial<Record<typeof side.connection.type, string>> = {
    postgresql: `SELECT c.reltuples AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ${first} AND c.relname = ${second} AND c.relkind IN ('r', 'm')`,
    mysql: `SELECT TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${first} AND TABLE_NAME = ${second}`,
    mssql: `SELECT SUM(p.rows) AS n FROM sys.partitions p JOIN sys.objects o ON o.object_id = p.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = ${first} AND o.name = ${second} AND p.index_id IN (0, 1)`,
    oracle: `SELECT num_rows AS n FROM all_tables WHERE owner = ${first} AND table_name = ${second}`,
    db2i: `SELECT SUM(NUMBER_ROWS) AS n FROM QSYS2.SYSPARTITIONSTAT WHERE TABLE_SCHEMA = ${first} AND TABLE_NAME = ${second}`,
    db2: `SELECT CARD AS n FROM SYSCAT.TABLES WHERE TABSCHEMA = ${first} AND TABNAME = ${second}`,
    clickhouse: `SELECT total_rows AS n FROM system.tables WHERE database = ${first} AND name = ${second}`,
  };
  try {
    const type = side.connection.type === 'mariadb' ? 'mysql' : side.connection.type;
    const sql = type === 'sqlite' ? `SELECT MAX(rowid) AS n FROM ${tableRef(side, table)}` : queries[type];
    if (!sql) return null;
    const [row] = await rowsOf(side, sql, type === 'sqlite' ? [] : [side.schema, table]);
    const count = row?.n === null || row?.n === undefined ? NaN : Number(row.n);
    return Number.isFinite(count) && count >= 0 ? Math.round(count) : null;
  } catch {
    return null;
  }
}

/** A unique number of every row, by which a table is read in parts. */
export interface RangeKey {
  /** SQL expression; the table is called T. */
  expression: string;
  /** Lowest and highest value when the database knows them; otherwise they are asked. */
  bounds: [string, string] | null;
}

const wholeNumber = (database: Endpoint['connection']['type'], dataType: string) => {
  const type = parseType(database, dataType);
  return type.kind === 'integer' || (type.kind === 'decimal' && (type.scale ?? 0) === 0);
};

export async function rangeKeyOf(side: Endpoint, table: string, columns: CatalogColumn[]): Promise<RangeKey | null> {
  const { type } = side.connection;
  // Keys of ClickHouse tables are not unique.
  if (type === 'clickhouse') return null;
  const usable = (names: string[]) => {
    const column = names.length === 1 ? columns.find((item) => item.name === names[0]) : undefined;
    return column && wholeNumber(type, column.dataType) && (column.isPrimaryKey || !column.nullable) ? column.name : null;
  };
  let name = usable(columns.filter((column) => column.isPrimaryKey).map((column) => column.name));
  if (!name) name = (await indexesOf(side, table)).filter((index) => index.unique).map((index) => usable(index.columns)).find(Boolean) ?? null;
  if (name) return { expression: `T.${side.driver.dialect.quoteIdentifier(name)}`, bounds: null };

  if (type === 'db2i') {
    // Position of the record in the file: IBM i reads from a position directly, without an index.
    const [first, second] = placeholders(side);
    const [row] = await rowsOf(
      side,
      `SELECT COUNT(*) AS members, SUM(NUMBER_ROWS + NUMBER_DELETED_ROWS) AS positions FROM QSYS2.SYSPARTITIONSTAT WHERE TABLE_SCHEMA = ${first} AND TABLE_NAME = ${second}`,
      [side.schema, table],
    ).catch(() => []);
    // Every member counts from 1.
    if (Number(row?.members) === 1 && Number(row.positions) > 0) return { expression: 'RRN(T)', bounds: ['1', String(row.positions)] };
  }
  return null;
}
