import { BadRequestException } from '@nestjs/common';
import type { DatabaseType, MigrationColumn, MigrationDefinition, MigrationTable, MigrationUpdate } from '@tiger-developer-platform/contracts';

import { findWriteStatement } from '../database/drivers/read-only';
import { isBlankSql } from '../database/drivers/sql-splitter';
import { tableRef, type CatalogColumn, type Endpoint } from './catalog';
import { parseType, renderType, targetName, type ColumnKind } from '../database/drivers/bulk/column-types';
import { literal } from './rules';
import { included } from './selection';
import { fromClause, oneStatement, type KeyRange } from './source-sql';

/*
 * An update migration joins the target (T) with the source's rows (S) in the
 * database: one pass over both tables, with or without an index. Row by row it
 * would search the target once for every row of the source.
 *
 * S has the columns k1… (match values), v1… (new values) and o1 (what decides
 * between duplicates).
 */

export interface UpdatePlan {
  match: MigrationColumn[];
  set: MigrationColumn[];
  update: MigrationUpdate;
  /** Columns of the target by name. */
  columns: Map<string, CatalogColumn>;
  /** Its primary key. */
  key: string[];
  /** Why the database cannot join both tables itself; null when it can. */
  reason: string | null;
}

const kindOf = (database: DatabaseType, type: string) => parseType(database, type).kind;
/** Kinds whose values SQL compares and assigns without surprises. */
const family = (kind: ColumnKind) => (['integer', 'decimal', 'float'].includes(kind) ? 'number' : kind);
/** Kinds that cannot be compared in every database. */
const COMPARABLE: ColumnKind[] = ['integer', 'decimal', 'float', 'boolean', 'char', 'varchar', 'date', 'time', 'timestamp', 'timestamptz', 'uuid'];

function reasonOf(source: Endpoint, target: Endpoint, columns: MigrationColumn[]): string | null {
  if (source.connection.id !== target.connection.id) return 'The source is another connection.';
  for (const column of columns) {
    if (typeof column.fixed === 'string') continue;
    if (column.rule) return `${column.target} has a rule.`;
    // What an expression gives is not known; the database converts it.
    if (column.expression?.trim()) continue;
    const from = kindOf(source.connection.type, column.sourceType);
    const to = kindOf(target.connection.type, column.targetType);
    if (family(from) !== family(to)) return `${column.source} (${column.sourceType}) and ${column.target} (${column.targetType}) have different types.`;
  }
  return null;
}

/** Checks an update; throws with what is wrong. */
export function planUpdate(source: Endpoint, target: Endpoint, definition: Pick<MigrationDefinition, 'tables' | 'update'>, existing: CatalogColumn[]): UpdatePlan {
  const refuse = (message: string) => new BadRequestException(message);
  const { update } = definition;
  const [table] = definition.tables;
  if (!update || definition.tables.length !== 1) throw refuse('An update migration has one table.');
  if (target.connection.type === 'clickhouse') throw refuse('ClickHouse tables cannot be updated from another table.');
  if (existing.length === 0) throw refuse(`Table ${table.target} was not found in the target.`);
  const columns = new Map(existing.map((column) => [column.name, column]));
  const used = included(table).map((column) => {
    const found = columns.get(column.target);
    if (!found) throw refuse(`Column ${column.target} was not found in ${table.target}.`);
    if (column.sequence) throw refuse(`${column.target}: an update cannot take numbers from a sequence.`);
    return { ...column, targetType: found.dataType, nullable: found.nullable };
  });
  const match = used.filter((column) => column.match);
  const set = used.filter((column) => !column.match);
  if (match.length === 0) throw refuse('Choose the columns that find the rows to update.');
  if (set.length === 0) throw refuse('Choose the columns to update.');
  const constant = match.find((column) => typeof column.fixed === 'string');
  if (constant) throw refuse(`${constant.target}: a fixed value cannot find rows. Use the condition of the target table.`);
  const ruled = match.find((column) => column.rule);
  if (ruled) throw refuse(`${ruled.target}: a rule cannot find rows. Use a column or an SQL expression.`);
  const computed = set.find((column) => columns.get(column.target)!.generated);
  if (computed) throw refuse(`${computed.target} is computed by the database.`);
  const key = existing.filter((column) => column.isPrimaryKey).map((column) => column.name);
  if (update.keepOld && key.length === 0) throw refuse(`${table.target} has no primary key: the old values cannot be kept.`);
  if (update.keepOld && set.some((column) => key.includes(column.target))) throw refuse('The old values cannot be kept when the primary key is changed.');
  if (['highest', 'lowest'].includes(update.duplicates) && !update.orderBy) throw refuse('Choose the column that decides between duplicates.');
  return { match, set, update, columns, key, reason: reasonOf(source, target, used) };
}

const guarded = (sql: string, table: string): string => {
  if (!oneStatement(sql)) throw new BadRequestException(`${table}: the condition or an expression has more than one statement.`);
  const write = findWriteStatement(sql);
  if (write) throw new BadRequestException(`${table}: conditions and expressions may only read (${write}).`);
  return sql;
};

/** The source's rows as S, before duplicates are looked at. */
export function sourceRows(source: Endpoint, target: Endpoint, table: MigrationTable, plan: UpdatePlan): string {
  const quote = source.driver.dialect.quoteIdentifier;
  const value = (column: MigrationColumn): string => {
    if (typeof column.fixed === 'string') return literal(target, { column: column.target, columnType: column.targetType }, column.fixed);
    if (column.expression?.trim()) return `(${column.expression.trim()})`;
    // Worked out here while the rows are copied to the work table; this only holds its place.
    if (column.rule) return 'NULL';
    if (!column.source) throw new BadRequestException(`${table.target}.${column.target}: choose where its value comes from.`);
    return `T.${quote(column.source)}`;
  };
  const list = [
    ...plan.match.map((column, index) => `${value(column)} AS k${index + 1}`),
    ...plan.set.map((column, index) => `${value(column)} AS v${index + 1}`),
    ...(plan.update.orderBy ? [`T.${quote(plan.update.orderBy)} AS o1`] : []),
  ];
  return guarded(`SELECT ${list.join(', ')} FROM ${fromClause(source, table)}${isBlankSql(table.where) ? '' : ` WHERE (\n${table.where}\n)`}`, table.source ?? 'Query');
}

const numbered = (letter: string, columns: unknown[]) => columns.map((_, index) => `${letter}${index + 1}`);

/** The work table that takes the source's rows when the database cannot join both tables itself. */
export function workTable(source: Endpoint, target: Endpoint, table: MigrationTable, plan: UpdatePlan, name: string): MigrationTable {
  const { type } = target.connection;
  const { orderBy, orderType } = plan.update;
  const named = (columns: MigrationColumn[], letter: string) =>
    columns.map((column, index): MigrationColumn => ({ ...column, target: targetName(`${letter}${index + 1}`, type, 'target'), nullable: true, key: false }));
  const order: MigrationColumn[] = orderBy
    ? [{ source: orderBy, expression: null, sourceType: orderType, target: targetName('o1', type, 'target'), targetType: renderType(type, parseType(source.connection.type, orderType)), nullable: true, key: false, include: true }]
    : [];
  return { ...table, target: name, action: 'append', ddl: null, after: [], columns: [...named(plan.match, 'k'), ...named(plan.set, 'v'), ...order] };
}

export const workRows = (target: Endpoint, plan: UpdatePlan, name: string): string =>
  `SELECT ${[...numbered('k', plan.match), ...numbered('v', plan.set), ...(plan.update.orderBy ? ['o1'] : [])].join(', ')} FROM ${tableRef(target, name)}`;

const filled = (plan: UpdatePlan, alias: string) => numbered('k', plan.match).map((name) => `${alias}.${name} IS NOT NULL`).join(' AND ');

/** S with one row per match value at most, unless duplicates are an error. */
export function distinctRows(rows: string, plan: UpdatePlan): string {
  const { duplicates } = plan.update;
  if (duplicates === 'stop') return rows;
  const names = [...numbered('k', plan.match), ...numbered('v', plan.set)].join(', ');
  const partition = `PARTITION BY ${numbered('D.k', plan.match).join(', ')}`;
  // Rows without a value to order by come last.
  const chosen = duplicates === 'skip' ? `COUNT(*) OVER (${partition})` : `ROW_NUMBER() OVER (${partition} ORDER BY CASE WHEN D.o1 IS NULL THEN 1 ELSE 0 END, D.o1 ${duplicates === 'highest' ? 'DESC' : 'ASC'})`;
  return `SELECT ${names} FROM (SELECT D.*, ${chosen} AS rn FROM (${rows}) D WHERE ${filled(plan, 'D')}) E WHERE rn = 1`;
}

/** Match values that more than one row of the source has. */
export function duplicateKeys(rows: string, plan: UpdatePlan): string {
  const names = numbered('D.k', plan.match);
  return `SELECT ${names.map((name, index) => `${name} AS k${index + 1}`).join(', ')}, COUNT(*) AS n FROM (${rows}) D WHERE ${filled(plan, 'D')} GROUP BY ${names.join(', ')} HAVING COUNT(*) > 1`;
}

export interface UpdateStatements {
  /** Changes the rows of a part; without one, of the whole table. */
  update(range?: PartRange): string;
  /** Keeps the values of the rows that will change; rows that are kept already are left alone. */
  keep(old: string, range?: PartRange): string;
  /** SELECT over the rows that match; `changing`: only those that will change. */
  select(list: string, changing: boolean): string;
}

export interface PartRange {
  /** SQL expression of the target's key. */
  expression: string;
  range: KeyRange;
}

export function updateStatements(target: Endpoint, table: MigrationTable, plan: UpdatePlan, rows: string): UpdateStatements {
  const { type } = target.connection;
  const quote = target.driver.dialect.quoteIdentifier;
  const reference = tableRef(target, table.target);
  // MySQL has no hash join for UPDATE: without an index it would read all of S for every row of T. The limit
  // makes it keep S as a result of its own, for which it builds a key.
  const kept = type === 'mysql' || type === 'mariadb' ? ' LIMIT 18446744073709551615' : '';
  const source = `(${distinctRows(rows, plan)}${kept}) S`;
  const { targetWhere, skipSame } = plan.update;
  const old = (column: MigrationColumn) => `T.${quote(column.target)}`;

  const match = plan.match.map((column, index) => `${old(column)} = S.k${index + 1}`);
  const filters = [
    ...(isBlankSql(targetWhere) ? [] : [`(\n${targetWhere}\n)`]),
    ...plan.set.filter((column) => column.onlyEmpty).map((column) => `${old(column)} IS NULL`),
    // One that cannot be compared may be different.
    ...(skipSame && plan.set.every((column) => COMPARABLE.includes(kindOf(type, column.targetType)))
      ? [`(${plan.set.map((column, index) => `${old(column)} <> S.v${index + 1} OR (${old(column)} IS NULL AND S.v${index + 1} IS NOT NULL) OR (${old(column)} IS NOT NULL AND S.v${index + 1} IS NULL)`).join(' OR ')})`]
      : []),
  ];
  const within = (part?: PartRange) => (part ? [`${part.expression} >= ${part.range.from}`, `${part.expression} < ${part.range.to}`] : []);
  const where = (conditions: string[]) => (conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '');
  const assign = (prefix = '') => plan.set.map((column, index) => `${prefix}${quote(column.target)} = S.v${index + 1}`).join(', ');

  const update = (part?: PartRange): string => {
    switch (type) {
      case 'oracle':
        // Columns that are updated may not be in the ON clause.
        return `MERGE INTO ${reference} T USING ${source} ON (${[...match, ...within(part)].join(' AND ')}) WHEN MATCHED THEN UPDATE SET ${assign('T.')}${where(filters)}`;
      case 'db2':
      case 'db2i':
        return `MERGE INTO ${reference} T USING ${source} ON (${[...match, ...within(part)].join(' AND ')}) WHEN MATCHED${filters.length ? ` AND ${filters.join(' AND ')}` : ''} THEN UPDATE SET ${assign()}`;
      case 'mysql':
      case 'mariadb':
        return `UPDATE ${reference} T JOIN ${source} ON ${match.join(' AND ')} SET ${assign('T.')}${where([...within(part), ...filters])}`;
      case 'mssql':
        return `UPDATE T SET ${assign()} FROM ${reference} T JOIN ${source} ON ${match.join(' AND ')}${where([...within(part), ...filters])}`;
      default:
        return `UPDATE ${reference} AS T SET ${assign()} FROM ${source}${where([...match, ...within(part), ...filters])}`;
    }
  };
  const select = (list: string, conditions: string[]) => `SELECT ${list} FROM ${reference} T JOIN ${source} ON ${match.join(' AND ')}${where(conditions)}`;
  // The condition of the target is part of the statement: it must not end it.
  guarded(select('1 AS one', filters), table.target);

  return {
    update,
    select: (list, changing) => select(list, changing ? filters : []),
    keep: (kept, part) => {
      const names = [...plan.key, ...plan.set.map((column) => column.target)].map(quote);
      const there = plan.key.map((name) => `O.${quote(name)} = T.${quote(name)}`).join(' AND ');
      const rest = [...within(part), ...filters, `NOT EXISTS (SELECT 1 FROM ${tableRef(target, kept)} O WHERE ${there})`];
      return `INSERT INTO ${tableRef(target, kept)} (${names.join(', ')}) ${select(names.map((name) => `T.${name}`).join(', '), rest)}`;
    },
  };
}

/** The table that keeps the old values: the key and the columns that change. */
export function oldValuesTable(target: Endpoint, plan: UpdatePlan, name: string): MigrationTable {
  const columns = [...plan.key, ...plan.set.map((column) => column.target)].map((column): MigrationColumn => {
    const found = plan.columns.get(column)!;
    const { type } = target.connection;
    return { source: column, expression: null, sourceType: found.dataType, target: column, targetType: renderType(type, parseType(type, found.dataType), found.isPrimaryKey), nullable: found.nullable, key: found.isPrimaryKey, include: true };
  });
  return { id: '0', source: null, query: null, where: '', target: name, action: 'append', columns, ddl: null, after: [] };
}

/** Definition that puts the old values back. */
export function undoDefinition(definition: MigrationDefinition, target: Endpoint, plan: UpdatePlan, old: string, name: string): MigrationDefinition {
  const table = oldValuesTable(target, plan, definition.tables[0].target);
  return {
    ...definition,
    name,
    source: definition.target,
    tables: [{ ...table, source: old, columns: table.columns.map((column) => ({ ...column, match: column.key })) }],
    update: { targetWhere: '', duplicates: 'stop', orderBy: null, orderType: '', skipSame: true, keepOld: false, rowsPerPart: plan.update.rowsPerPart },
  };
}
