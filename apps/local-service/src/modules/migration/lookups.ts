import type { MigrationLookup, MigrationTable } from '@tiger-developer-platform/contracts';

import type { BulkReader } from '../database/drivers/bulk/bulk';
import { parseType, type ColumnType } from '../database/drivers/bulk/column-types';
import { converter, type CellValue } from '../database/drivers/bulk/values';
import { columnsOf, estimateRows, indexesOf, rowsOf, tableRef, type Endpoint } from './catalog';
import { literal } from './rules';
import { included } from './selection';

/** A table with more rows is not kept in memory: its rows are asked for batch by batch. */
const KEPT_ROWS = 2_000_000;
/** Oracle takes at most 1000 values in a list. */
const VALUES_PER_QUERY = 1000;
const QUERIES_AT_ONCE = 4;
const SHOWN_VALUES = 5;

const NUMBER = /^([+-]?)0*(\d*)(?:\.(\d*?)0*)?$/;
const isNumber = ({ kind }: ColumnType) => kind === 'integer' || kind === 'decimal';
const isText = ({ kind, unknown }: ColumnType) => !unknown && ['char', 'varchar', 'text', 'uuid'].includes(kind);

/** Several rows have the value, and not the same result. */
const SEVERAL = Symbol('several');
type Found = Map<string, CellValue | typeof SEVERAL>;

/** The form in which two values are compared, whatever their types; null for no value. */
export function lookupKey(value: CellValue, match: ColumnType): string | null {
  if (value === null) return null;
  const text = String(converter({ kind: 'text' }, { kind: 'text' }, { trimChar: true, target: 'sqlite', nullable: true })(value)).trimEnd();
  if (!text.trim()) return null;
  if (match.kind === 'uuid') return text.trim().toLowerCase();
  if (!isNumber(match)) return text;
  const parts = NUMBER.exec(text.trim());
  if (!parts || !/\d/.test(text)) return text;
  const digits = `${parts[2] || '0'}${parts[3] ? `.${parts[3]}` : ''}`;
  return parts[1] === '-' && digits !== '0' ? `-${digits}` : digits;
}

/** Finds values of a target table by a value of the source, such as the new ID of a parent row by its old number. */
export class Lookup {
  /** Rows without a match that got NULL. */
  empty = 0;
  private readonly examples = new Set<string>();
  private kept: Found | null = null;

  private constructor(
    private readonly target: Endpoint,
    private readonly lookup: MigrationLookup,
    private readonly match: ColumnType & { dataType: string },
    /** Type of the value that is found. */
    readonly type: ColumnType,
  ) {}

  /** Throws when the table or a column is not there, or cannot be compared. */
  static async open(target: Endpoint, lookup: MigrationLookup): Promise<Lookup> {
    const columns = await columnsOf(target, lookup.table).catch(() => []);
    if (columns.length === 0) throw new Error(`Table ${lookup.table} was not found in ${target.schema}.`);
    const [match, value] = [lookup.match, lookup.value].map((name) => {
      const column = columns.find((item) => item.name === name);
      if (!column) throw new Error(`Column ${name} was not found in ${lookup.table}.`);
      return { ...parseType(target.connection.type, column.dataType), dataType: column.dataType };
    });
    if (!isNumber(match) && !isText(match)) throw new Error(`${lookup.table}.${lookup.match} (${match.dataType}): rows can only be looked up by a number or a text.`);
    return new Lookup(target, lookup, match, value);
  }

  private select(condition: string): string {
    const { bulk, driver } = this.target;
    const column = (name: string, type: ColumnType) => {
      const reference = `T.${driver.dialect.quoteIdentifier(name)}`;
      return bulk.select?.(reference, type) ?? reference;
    };
    const quote = driver.dialect.quoteIdentifier;
    return `SELECT ${column(this.lookup.match, this.match)} AS ${quote('k')}, ${column(this.lookup.value, this.type)} AS ${quote('v')} FROM ${tableRef(this.target, this.lookup.table)} T WHERE ${condition}`;
  }

  private add(found: Found, match: CellValue, value: CellValue): void {
    const key = lookupKey(match, this.match);
    if (key === null) return;
    const before = found.get(key);
    found.set(key, before === undefined || (before !== SEVERAL && String(before) === String(value)) ? value : SEVERAL);
  }

  /** Reads the table into memory, unless it is too large. Its connection is closed before the copy opens its own. */
  async load(readers: Set<BulkReader>, assertRunning: () => void): Promise<void> {
    const { target, lookup } = this;
    if (((await estimateRows(target, lookup.table)) ?? 0) > KEPT_ROWS) return;
    assertRunning();
    const reader = await target.bulk.openReader(target.connection, target.password, { readUncommitted: false });
    readers.add(reader);
    try {
      const found: Found = new Map();
      for await (const rows of reader.read(this.select(`T.${target.driver.dialect.quoteIdentifier(lookup.match)} IS NOT NULL`), { rows: 10_000, bytes: 4_000_000 })) {
        assertRunning();
        for (const [match, value] of rows) this.add(found, match, value);
        // The statistics were wrong.
        if (found.size > KEPT_ROWS) return;
      }
      this.kept = found;
    } finally {
      readers.delete(reader);
      await reader.close().catch(() => undefined);
    }
  }

  private async ask(keys: string[]): Promise<Found> {
    const { target, lookup, match } = this;
    const found: Found = new Map();
    // No number column has something else, and the database would refuse the query.
    const asked = isNumber(match) ? keys.filter((key) => /^-?\d+(\.\d+)?$/.test(key)) : keys;
    const name = `T.${target.driver.dialect.quoteIdentifier(lookup.match)}`;
    // SQLite compares the padding of a CHAR column too.
    const column = target.connection.type === 'sqlite' && match.kind === 'char' ? `RTRIM(${name})` : name;
    const lists = Array.from({ length: Math.ceil(asked.length / VALUES_PER_QUERY) }, (_, index) => asked.slice(index * VALUES_PER_QUERY, (index + 1) * VALUES_PER_QUERY));
    const work = async () => {
      for (let list = lists.shift(); list; list = lists.shift()) {
        const values = list.map((key) => literal(target, { column: lookup.match, columnType: match.dataType }, key));
        for (const row of await rowsOf(target, this.select(`${column} IN (${values.join(', ')})`), [], VALUES_PER_QUERY + 1)) this.add(found, row.k as CellValue, row.v as CellValue);
      }
    };
    await Promise.all(Array.from({ length: Math.min(QUERIES_AT_ONCE, lists.length) }, work));
    return found;
  }

  /** The value for each cell of the source; an error for those without one. */
  async find(cells: CellValue[]): Promise<Array<CellValue | Error>> {
    const { table, match, value: result, missing } = this.lookup;
    const keys = cells.map((cell) => lookupKey(cell, this.match));
    const found = this.kept ?? (await this.ask([...new Set(keys.filter((key) => key !== null))]));
    return keys.map((key) => {
      // No reference in the source: none in the target.
      if (key === null) return null;
      const value = found.get(key);
      if (value === SEVERAL) return new Error(`Several rows of ${table} have ${match} = ${key.slice(0, 80)}, with different values of ${result}`);
      if (value !== undefined) return value;
      if (missing === 'reject') return new Error(`No row of ${table} has ${match} = ${key.slice(0, 80)}`);
      this.empty++;
      if (this.examples.size < SHOWN_VALUES) this.examples.add(key.slice(0, 80));
      return null;
    });
  }

  /** What to tell about rows without a match; null when all had one. */
  warning(column: string): string | null {
    if (this.empty === 0) return null;
    return `${column}: ${this.empty} row${this.empty === 1 ? ' has' : 's have'} no match in ${this.lookup.table} and got NULL (${this.lookup.column}: ${[...this.examples].join(', ')}${this.empty > this.examples.size ? ', …' : ''}).`;
  }

  /** What makes the lookup slow; null when nothing does. */
  async slowness(): Promise<string | null> {
    const { target, lookup } = this;
    const rows = await estimateRows(target, lookup.table);
    if (rows === null || rows <= KEPT_ROWS) return null;
    if ((await indexesOf(target, lookup.table)).some((index) => index.columns[0] === lookup.match)) return null;
    return `${lookup.table} is large and has no index on ${lookup.match}: looking up its rows reads the whole table again and again. Create an index first.`;
  }
}

/** Checks the lookups of a mapping; the first one that cannot work is the problem. */
export async function checkLookups(target: Endpoint, table: MigrationTable): Promise<{ problem: string | null; warnings: string[] }> {
  const warnings: string[] = [];
  for (const column of included(table)) {
    if (!column.lookup) continue;
    try {
      const slow = await (await Lookup.open(target, column.lookup)).slowness();
      if (slow) warnings.push(`${column.target}: ${slow}`);
    } catch (error) {
      return { problem: `${table.target}.${column.target}: ${(error as Error).message}`, warnings };
    }
  }
  return { problem: null, warnings };
}

/** Positions of the tables in the order to copy them: after those their rows are looked up in. */
export function copyOrder(tables: Array<Pick<MigrationTable, 'target' | 'columns'>>): number[] {
  const order: number[] = [];
  const open = new Set<number>();
  const visit = (index: number) => {
    if (order.includes(index)) return;
    if (open.has(index)) throw new Error(`${tables[index].target}: its rows are looked up in a table that looks up its own rows there.`);
    open.add(index);
    for (const name of lookedUp(tables[index])) {
      const parent = tables.findIndex((table) => table.target === name);
      if (parent >= 0) visit(parent);
    }
    open.delete(index);
    order.push(index);
  };
  tables.forEach((_, index) => visit(index));
  return order;
}

/** Target tables the values of a table are looked up in. */
export const lookedUp = (table: Pick<MigrationTable, 'columns'>): string[] => included(table).flatMap((column) => (column.lookup ? [column.lookup.table] : []));
