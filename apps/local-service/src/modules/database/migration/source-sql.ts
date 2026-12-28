import { BadRequestException } from '@nestjs/common';
import type { MigrationTable } from '@tiger-developer-platform/contracts';

import { findWriteStatement } from '../drivers/read-only';
import { isBlankSql, splitSqlSegments, stripTrailingSemicolons } from '../drivers/sql-splitter';
import { tableRef, type Endpoint, type RangeKey } from './catalog';
import { parseType } from './column-types';

/** Part of a table: keys from `from` up to, but not including, `to`. */
export interface KeyRange {
  from: string;
  to: string;
}

const oneStatement = (sql: string) => splitSqlSegments(sql).filter((segment) => !isBlankSql(segment)).length <= 1;

/** SELECT of a table's rows in the order of its columns, with the key as an extra last column when it is read in parts. */
export function sourceSelect(side: Endpoint, table: MigrationTable, part?: { key: RangeKey; range: KeyRange; after: string | null }): string {
  const quote = side.driver.dialect.quoteIdentifier;
  const columns = table.columns.filter((column) => column.include).map((column) => {
    if (column.expression?.trim()) return `(${column.expression.trim()})`;
    if (!column.source) throw new BadRequestException(`${table.target}.${column.target}: choose a source column or write an expression.`);
    const name = `T.${quote(column.source)}`;
    return side.bulk.select?.(name, parseType(side.connection.type, column.sourceType)) ?? name;
  });
  if (columns.length === 0) throw new BadRequestException(`${table.target}: no columns are selected.`);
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
