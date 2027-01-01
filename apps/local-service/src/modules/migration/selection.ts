import { BadRequestException } from '@nestjs/common';
import type { MigrationColumn, MigrationRuleValue, MigrationTable } from '@tiger-developer-platform/contracts';

import type { Endpoint } from './catalog';
import { parseType, type ColumnType } from '../database/drivers/bulk/column-types';
import { caseSql } from './rules';
import { converter, fixedValue, type CellValue, type ConvertOptions } from '../database/drivers/bulk/values';

/** Where the value of a target column is found. */
export type Origin =
  /** A cell of the row that was read. */
  | { from: 'cell'; index: number; type: ColumnType }
  | { from: 'fixed'; text: string | null }
  /** Numbers are taken from the target for each batch (see TableCopy). */
  | { from: 'sequence'; name: string }
  /** The cell has the value to look for in the target, which is done for each batch (see Lookup). */
  | { from: 'lookup'; index: number; type: ColumnType }
  /** The cell has the number of the case that holds. */
  | { from: 'rule'; index: number; cases: Origin[] };

export interface Selection {
  /** What is read from the source; each expression once. */
  expressions: string[];
  /** One per included column. */
  origins: Origin[];
}

export const included = (table: Pick<MigrationTable, 'columns'>) => table.columns.filter((column) => column.include);

export function selectionOf(side: Endpoint, table: MigrationTable): Selection {
  const expressions: string[] = [];
  const cell = (expression: string) => {
    const index = expressions.indexOf(expression);
    return index < 0 ? expressions.push(expression) - 1 : index;
  };
  const columnCell = (name: string, dataType: string): Extract<Origin, { from: 'cell' }> => {
    const type = parseType(side.connection.type, dataType);
    const reference = `T.${side.driver.dialect.quoteIdentifier(name)}`;
    return { from: 'cell', index: cell(side.bulk.select?.(reference, type) ?? reference), type };
  };
  const ruleValue = ({ kind, value, columnType }: MigrationRuleValue): Origin => (kind === 'column' ? columnCell(value, columnType) : { from: 'fixed', text: kind === 'null' ? null : value });
  const originOf = (column: MigrationColumn): Origin => {
    if (column.sequence) return { from: 'sequence', name: column.sequence };
    if (column.lookup) {
      if (column.lookup.table === table.target) throw new BadRequestException(`${table.target}.${column.target}: values cannot be looked up in the table that is being filled.`);
      return { ...columnCell(column.lookup.column, column.lookup.columnType), from: 'lookup' };
    }
    if (typeof column.fixed === 'string') return { from: 'fixed', text: column.fixed };
    if (column.rule) return { from: 'rule', index: cell(caseSql(side, column.rule)), cases: [...column.rule.cases.map((item) => item.value), column.rule.otherwise].map(ruleValue) };
    if (column.expression?.trim()) return { from: 'cell', index: cell(`(${column.expression.trim()})`), type: { kind: 'text' } };
    if (!column.source) throw new BadRequestException(`${table.target}.${column.target}: choose where its value comes from.`);
    return columnCell(column.source, column.sourceType);
  };

  const origins = included(table).map(originOf);
  if (origins.length === 0) throw new BadRequestException(`${table.target}: no columns are selected.`);
  // Fixed values and sequences only: the rows still have to be counted out.
  if (expressions.length === 0) expressions.push('1');
  return { expressions, origins };
}

/** Function that takes a column's value out of a row of the source, as the target column wants it. */
export function cellOf(origin: Origin, to: ColumnType, options: ConvertOptions): (row: CellValue[]) => CellValue {
  if (origin.from === 'fixed') {
    const value = fixedValue(origin.text, to, options);
    return () => value;
  }
  if (origin.from === 'sequence') {
    // Shows early that the column cannot hold a number; the number itself is put in later.
    fixedValue('1', to, options);
    return () => null;
  }
  // Put in later too.
  if (origin.from === 'lookup') return () => null;
  const { index } = origin;
  if (origin.from === 'cell') {
    const convert = converter(origin.type, to, options);
    return (row) => convert(row[index]);
  }
  const cases = origin.cases.map((item) => cellOf(item, to, options));
  return (row) => cases[Number(row[index])](row);
}
