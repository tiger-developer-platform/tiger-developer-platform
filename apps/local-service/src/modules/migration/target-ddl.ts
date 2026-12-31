import type { DatabaseIndex, DatabaseType, MigrationColumn } from '@tiger-developer-platform/contracts';

import type { SqlDialect } from '../database/drivers/database-driver.interface';

const included = (columns: MigrationColumn[]) => columns.filter((column) => column.include);

/** CREATE TABLE for the target, with its primary key. */
export function createTableDdl(database: DatabaseType, dialect: SqlDialect, schema: string, table: string, columns: MigrationColumn[]): string {
  const quote = dialect.quoteIdentifier;
  const reference = `${quote(schema)}.${quote(table)}`;
  const used = included(columns);
  const keys = used.filter((column) => column.key).map((column) => quote(column.target));
  const nullable = (column: MigrationColumn) => column.nullable && !column.key;

  if (database === 'clickhouse') {
    const lines = used.map((column) => `  ${quote(column.target)} ${nullable(column) ? `Nullable(${column.targetType})` : column.targetType}`);
    return `CREATE TABLE ${reference} (\n${lines.join(',\n')}\n)\nENGINE = MergeTree\nORDER BY ${keys.length ? `(${keys.join(', ')})` : 'tuple()'}`;
  }

  const lines = used.map((column) => `  ${quote(column.target)} ${column.targetType}${nullable(column) ? '' : ' NOT NULL'}`);
  if (keys.length) lines.push(`  PRIMARY KEY (${keys.join(', ')})`);
  return `CREATE TABLE ${reference} (\n${lines.join(',\n')}\n)`;
}

/** CREATE INDEX statements for the source's indexes whose columns are all copied. */
export function createIndexDdl(database: DatabaseType, dialect: SqlDialect, schema: string, table: string, columns: MigrationColumn[], indexes: DatabaseIndex[]): string[] {
  if (database === 'clickhouse') return [];
  const quote = dialect.quoteIdentifier;
  const targets = new Map(included(columns).flatMap((column) => (column.source ? [[column.source, column] as const] : [])));
  const key = included(columns).filter((column) => column.key).map((column) => column.target).join('\n');
  const seen = new Set<string>(key ? [key] : []);
  return indexes.flatMap((index) => {
    if (index.primary || index.columns.length === 0 || !index.columns.every((name) => targets.has(name))) return [];
    const names = index.columns.map((name) => targets.get(name)!);
    // Long text and binary columns cannot be indexed in most databases.
    if (names.some((column) => /LOB|TEXT|max\)|bytea|json|xml/i.test(column.targetType) && !['postgresql', 'sqlite'].includes(database))) return [];
    const id = names.map((column) => column.target).join('\n');
    if (seen.has(id)) return [];
    seen.add(id);
    const name = `${table}_${names.map((column) => column.target).join('_')}`.slice(0, 50) + `_ix${seen.size}`;
    // SQLite puts the schema before the index, not the table.
    const [indexRef, tableRef] = database === 'sqlite' ? [`${quote(schema)}.${quote(name)}`, quote(table)] : [quote(name), `${quote(schema)}.${quote(table)}`];
    const qualified = ['oracle', 'db2', 'db2i'].includes(database) ? `${quote(schema)}.${quote(name)}` : indexRef;
    return [`CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${qualified} ON ${tableRef} (${names.map((column) => quote(column.target)).join(', ')})`];
  });
}
