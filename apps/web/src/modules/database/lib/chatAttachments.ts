import type { AiChatAttachment, ConnectionProfile, DatabaseColumn, DatabaseForeignKey, DatabaseIndex } from '@tiger-developer-platform/contracts';

import type { QueryTab } from '../tabs.ts';
import { databases } from './databases.ts';

/** Longest text of an attachment; the service takes a little more. */
const LIMIT = 150_000;
const PLAN_LIMIT = 30_000;

type ColumnInfo = Pick<DatabaseColumn, 'name' | 'dataType' | 'nullable' | 'isPrimaryKey'> & Partial<Pick<DatabaseColumn, 'defaultValue' | 'comment'>>;

export interface TableInfo {
  name: string;
  type: 'table' | 'view';
  columns: ColumnInfo[];
  indexes: DatabaseIndex[] | null;
}

const heading = (connection: ConnectionProfile | null, schema: string | null) =>
  [connection && `Database: ${databases[connection.type]?.label ?? connection.type}`, schema && `Schema: ${schema}`].filter(Boolean).join('\n');

const origin = (connection: ConnectionProfile | null, schema: string | null) => ({
  ...(connection ? { connectionId: connection.id, databaseType: connection.type } : {}),
  ...(schema ? { schema } : {}),
});

function tableText({ name, type, columns, indexes }: TableInfo, foreignKeys: DatabaseForeignKey[]): string {
  return [
    `${type} ${name}`,
    ...columns.map((column) =>
      [
        `  ${column.name} ${column.dataType}`,
        column.isPrimaryKey && 'PRIMARY KEY',
        !column.nullable && !column.isPrimaryKey && 'NOT NULL',
        column.defaultValue && `DEFAULT ${column.defaultValue}`,
        column.comment && `-- ${column.comment.replace(/\s+/g, ' ')}`,
      ]
        .filter(Boolean)
        .join(' '),
    ),
    ...foreignKeys.filter((key) => key.table === name).map((key) => `  FOREIGN KEY (${key.columns.join(', ')}) -> ${key.referencedTable} (${key.referencedColumns.join(', ')})`),
    ...(indexes ?? []).filter((index) => !index.primary).map((index) => `  ${index.unique ? 'UNIQUE INDEX' : 'INDEX'} ${index.name} (${index.columns.join(', ')})`),
  ].join('\n');
}

/** Tables as text: their structure only, never rows. */
export function schemaAttachment(
  connection: ConnectionProfile,
  schema: string,
  title: string,
  tables: TableInfo[],
  foreignKeys: DatabaseForeignKey[],
  truncated = false,
): AiChatAttachment {
  let text = `${heading(connection, schema)}\nStructure only, no data.`;
  let count = 0;
  for (const table of tables) {
    const next = tableText(table, foreignKeys);
    if (text.length + next.length > LIMIT) break;
    text += `\n\n${next}`;
    count += 1;
  }
  const left = tables.slice(count).map((table) => table.name);
  if (left.length) text += `\n\n(${left.length} more tables are left out: ${left.slice(0, 200).join(', ')}${left.length > 200 ? '…' : ''})`;
  if (truncated) text += '\n\n(The schema has more tables than are listed here.)';
  return { kind: 'schema', title, text, ...origin(connection, schema) };
}

/** The query of a tab with its last error and plan; its results are not included. */
export function queryAttachment(tab: Pick<QueryTab, 'id' | 'title' | 'sql' | 'schema' | 'error' | 'lastRunSql' | 'plan'>, connection: ConnectionProfile | null): AiChatAttachment {
  // The error of an earlier version of the query would mislead.
  const error = tab.error && tab.lastRunSql && tab.sql.includes(tab.lastRunSql.trim()) ? tab.error : null;
  const sql = tab.sql.trim();
  return {
    kind: 'query',
    title: tab.title,
    text: [
      heading(connection, tab.schema),
      sql.length > LIMIT ? `${sql.slice(0, LIMIT)}\n(cut: ${sql.length - LIMIT} more characters)` : sql,
      error && `Error of the last run:\n${error}`,
      tab.plan?.raw && `Estimated query plan:\n${tab.plan.raw.slice(0, PLAN_LIMIT)}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    tabId: tab.id,
    ...origin(connection, tab.schema),
  };
}

/** The query of a tab whose last run failed: as it was run, if it was changed since. */
export function failedQueryAttachment(tab: Parameters<typeof queryAttachment>[0], connection: ConnectionProfile | null): AiChatAttachment {
  const run = tab.lastRunSql?.trim() || tab.sql;
  return queryAttachment({ ...tab, lastRunSql: run, sql: tab.sql.includes(run) ? tab.sql : run }, connection);
}
