import { BadRequestException } from '@nestjs/common';
import type { MigrationTable } from '@tiger-developer-platform/contracts';

import { findWriteStatement } from '../database/drivers/read-only';
import { isBlankSql, splitSqlSegments, stripTrailingSemicolons } from '../database/drivers/sql-splitter';
import { tableRef, type Endpoint, type RangeKey } from './catalog';

/** Part of a table: keys from `from` up to, but not including, `to`. */
export interface KeyRange {
  from: string;
  to: string;
}

export const oneStatement = (sql: string) => splitSqlSegments(sql).filter((segment) => !isBlankSql(segment)).length <= 1;

/** SELECT of the expressions of a table's selection, with the key as an extra last column when it is read in parts. */
export function sourceSelect(side: Endpoint, table: MigrationTable, expressions: string[], part?: { key: RangeKey; range: KeyRange; after: string | null }): string {
  const quote = side.driver.dialect.quoteIdentifier;
  const columns = [...expressions];
  if (part) columns.push(part.key.expression);
  // Distinct names: some databases refuse a cursor with two columns of one name.
  const list = columns.map((column, index) => `${column} AS ${quote(`c${index}`)}`).join(', ');
  const sql = `SELECT ${list} FROM ${fromClause(side, table)}`;
  const conditions = [
    ...(isBlankSql(table.where) ? [] : [`(\n${table.where}\n)`]),
    ...(part ? [part.after === null ? `${part.key.expression} >= ${part.range.from}` : `${part.key.expression} > ${part.after}`, `${part.key.expression} < ${part.range.to}`] : []),
  ];
  const text = `${sql}${conditions.length ? ` WHERE ${conditions.join(' AND ')}` : ''}${part ? ` ORDER BY ${part.key.expression}` : ''}`;
  // A condition or expression is one part of a query: it must not end it and start another.
  if (!oneStatement(text)) throw new BadRequestException(`${table.target}: the condition or an expression has more than one statement.`);
  const write = findWriteStatement(text);
  if (write) throw new BadRequestException(`${table.target}: the source is only read (${write}).`);
  return text;
}

/** The source table or query, called T. */
export function fromClause(side: Endpoint, table: Pick<MigrationTable, 'source' | 'query'>): string {
  if (table.query?.trim()) return `(\n${stripTrailingSemicolons(table.query)}\n) T`;
  if (!table.source) throw new BadRequestException('Choose a source table or write a query.');
  return `${tableRef(side, table.source)} T`;
}

export function countSql(side: Endpoint, table: MigrationTable): string {
  return `SELECT COUNT(*) AS n FROM ${fromClause(side, table)}${isBlankSql(table.where) ? '' : ` WHERE (\n${table.where}\n)`}`;
}
