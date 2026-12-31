import { BadRequestException } from '@nestjs/common';
import type { MigrationCondition, MigrationRule } from '@tiger-developer-platform/contracts';

import type { Endpoint } from './catalog';
import { parseType } from '../database/drivers/bulk/column-types';

const NUMBER = /^[+-]?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(:\d{2}(?:\.\d{1,9})?)?)?$/;
const TIME = /^\d{2}:\d{2}(:\d{2})?$/;

/** Text as a literal of the source database. */
function quoted({ connection: { type } }: Endpoint, value: string): string {
  // A backslash escapes the next character there.
  const text = ['mysql', 'mariadb', 'clickhouse'].includes(type) ? value.replace(/\\/g, '\\\\') : value;
  // Without N the letters outside the code page are lost.
  // eslint-disable-next-line no-control-regex
  return `${type === 'mssql' && /[^\x00-\x7f]/.test(value) ? 'N' : ''}'${text.replace(/'/g, "''")}'`;
}

/** The value a user typed, as a literal that can be compared with the column. */
export function literal(side: Endpoint, condition: Pick<MigrationCondition, 'column' | 'columnType'>, typed: string): string {
  const { type } = side.connection;
  const refuse = (what: string) => new BadRequestException(`${condition.column}: "${typed.slice(0, 50)}" is not ${what}.`);
  const value = typed.trim();
  switch (parseType(type, condition.columnType).kind) {
    case 'integer':
    case 'decimal':
    case 'float':
      // Where true and false are kept as numbers.
      if (/^(true|false)$/i.test(value)) return /^true$/i.test(value) ? '1' : '0';
      if (!NUMBER.test(value)) throw refuse('a number');
      return value;
    case 'boolean': {
      const yes = /^(1|true|t|yes|y)$/i.test(value);
      if (!yes && !/^(0|false|f|no|n)$/i.test(value)) throw refuse('true or false');
      return ['mysql', 'mariadb', 'mssql', 'sqlite', 'clickhouse'].includes(type) ? (yes ? '1' : '0') : yes ? 'TRUE' : 'FALSE';
    }
    case 'date':
      if (!DATE.test(value)) throw refuse('a date like 2024-12-31');
      if (type === 'sqlite') return `'${value}'`;
      if (type === 'mssql') return `CONVERT(date, '${value}', 23)`;
      if (type === 'clickhouse') return `toDate32('${value}')`;
      return type === 'db2' || type === 'db2i' ? `DATE('${value}')` : `DATE '${value}'`;
    case 'timestamp':
    case 'timestamptz': {
      const parts = DATE_TIME.exec(value);
      if (!parts) throw refuse('a date like 2024-12-31 or 2024-12-31 23:59:59');
      const text = `${parts[1]} ${parts[2] ?? '00:00'}${parts[3] ?? ':00'}`;
      // Dates are text there: a date alone comes before all times of the day.
      if (type === 'sqlite') return `'${parts[2] ? text : parts[1]}'`;
      if (type === 'mssql') return `CONVERT(datetime2, '${text}', 121)`;
      if (type === 'clickhouse') return `toDateTime64('${text}', 6)`;
      return type === 'db2' || type === 'db2i' ? `TIMESTAMP('${text.replace(' ', '-').replace(/:/g, '.')}')` : `TIMESTAMP '${text}'`;
    }
    case 'time':
      if (!TIME.test(value)) throw refuse('a time like 23:59:59');
      return `'${value}'`;
    case 'binary':
      throw new BadRequestException(`${condition.column}: binary values can only be compared with "is empty".`);
    default:
      return quoted(side, typed);
  }
}

function conditionSql(side: Endpoint, condition: MigrationCondition): string {
  const { type } = side.connection;
  const { operator } = condition;
  const { kind } = parseType(type, condition.columnType);
  const name = `T.${side.driver.dialect.quoteIdentifier(condition.column)}`;
  // SQLite compares the padding of a CHAR column too.
  const column = type === 'sqlite' && kind === 'char' ? `RTRIM(${name})` : name;
  const text = kind === 'char' || kind === 'varchar' || kind === 'text';
  const value = (typed: string) => literal(side, condition, typed);

  if (operator === 'empty' || operator === 'notEmpty') {
    // Oracle: a text of blanks is trimmed to NULL. SQL Server ignores blanks at the end, and old versions have no TRIM.
    const empty = !text ? `${column} IS NULL` : type === 'oracle' ? `TRIM(${column}) IS NULL` : `(${column} IS NULL OR ${type === 'mssql' ? column : `TRIM(${column})`} = '')`;
    return operator === 'empty' ? empty : `NOT (${empty})`;
  }
  if (operator === 'in' || operator === 'notIn') {
    const values = condition.value.split(',').map((item) => item.trim()).filter(Boolean);
    if (values.length === 0) throw new BadRequestException(`${condition.column}: write the values, separated by commas.`);
    const list = `(${values.map(value).join(', ')})`;
    return operator === 'in' ? `${column} IN ${list}` : `(${column} NOT IN ${list} OR ${column} IS NULL)`;
  }
  if (operator === 'startsWith' || operator === 'endsWith' || operator === 'contains') {
    if (!text) throw new BadRequestException(`${condition.column}: only texts can start with, end with or contain something.`);
    if (!condition.value) throw new BadRequestException(`${condition.column}: write the text to look for.`);
    // The padding of a CHAR column is not part of its text.
    const searched = operator === 'endsWith' && kind === 'char' ? `RTRIM(${column})` : column;
    if (type === 'clickhouse') return operator === 'contains' ? `position(${searched}, ${quoted(side, condition.value)}) > 0` : `${operator}(${searched}, ${quoted(side, condition.value)})`;
    // Only what is special may be escaped: Oracle and Db2 refuse others.
    const escaped = condition.value.replace(type === 'mssql' ? /[!%_[]/g : /[!%_]/g, '!$&');
    return `${searched} LIKE ${quoted(side, `${operator === 'startsWith' ? '' : '%'}${escaped}${operator === 'endsWith' ? '' : '%'}`)} ESCAPE '!'`;
  }
  if (operator === 'between') return `${column} BETWEEN ${value(condition.value)} AND ${value(condition.to)}`;
  // For people an empty value is also "not A"; in SQL it is neither.
  if (operator === 'ne') return `(${column} <> ${value(condition.value)} OR ${column} IS NULL)`;
  return `${column} ${{ eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' }[operator]} ${value(condition.value)}`;
}

/** Number of the case that holds for a row, from 0; the number of cases when none does. The values are put in by the copy, so that they need not have one SQL type. */
export function caseSql(side: Endpoint, rule: MigrationRule): string {
  const cases = rule.cases.map(({ match, conditions }, index) => `WHEN ${conditions.map((condition) => conditionSql(side, condition)).join(match === 'any' ? ' OR ' : ' AND ')} THEN ${index}`);
  return `CASE ${cases.join(' ')} ELSE ${rule.cases.length} END`;
}
