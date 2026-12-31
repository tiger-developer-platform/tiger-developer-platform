import { BadRequestException, Injectable } from '@nestjs/common';
import type { MigrationDefinition, MigrationUpdatePreview } from '@tiger-developer-platform/contracts';

import { columnsOf, type Endpoint } from './catalog';
import { MigrationPlannerService } from './planner.service';
import { parseType } from '../database/drivers/bulk/column-types';
import { literal } from './rules';
import { cellOf, selectionOf } from './selection';
import { sourceSelect } from './source-sql';
import { duplicateKeys, planUpdate, sourceRows, undoDefinition, updateStatements, workRows, type UpdatePlan } from './update-sql';
import type { CellValue } from '../database/drivers/bulk/values';

const SAMPLE_ROWS = 50;
/** Source rows whose matches are looked up when the source is another database. */
const LOOKED_UP = 20;
const SAMPLE_TIMEOUT_MS = 120_000;
/** Counting joins both tables as a whole. */
const COUNT_TIMEOUT_MS = 30 * 60_000;

const two = (value: number) => String(value).padStart(2, '0');
const text = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (Object.prototype.toString.call(value) === '[object Date]') {
    const date = value as Date;
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value as string | number).slice(0, 500);
};

/** Shows what an update migration would do. Changes nothing. */
@Injectable()
export class MigrationUpdatesService {
  constructor(private readonly planner: MigrationPlannerService) {}

  private async resolve(definition: MigrationDefinition): Promise<{ source: Endpoint; target: Endpoint; plan: UpdatePlan }> {
    const [source, target] = await Promise.all([this.planner.endpoint(definition.source), this.planner.endpoint(definition.target)]);
    const existing = definition.tables.length ? await columnsOf(target, definition.tables[0].target) : [];
    return { source, target, plan: planUpdate(source, target, definition, existing) };
  }

  /** Refuses an update that cannot run. */
  async check(definition: MigrationDefinition): Promise<void> {
    const { source, target, plan } = await this.resolve(definition);
    updateStatements(target, definition.tables[0], plan, sourceRows(source, target, definition.tables[0], plan));
  }

  async undo(definition: MigrationDefinition, old: string, name: string): Promise<MigrationDefinition> {
    const { target, plan } = await this.resolve(definition);
    if ((await columnsOf(target, old).catch(() => [])).length === 0) throw new BadRequestException(`The table with the old values, ${old}, was not found any more.`);
    return undoDefinition(definition, target, plan, old, name);
  }

  async preview(definition: MigrationDefinition, count: boolean): Promise<MigrationUpdatePreview> {
    const { source, target, plan } = await this.resolve(definition);
    const [table] = definition.tables;
    const rows = sourceRows(source, target, table, plan);
    const statements = updateStatements(target, table, plan, plan.reason ? workRows(target, plan, 'TDP_WORK') : rows);
    // Fails for a condition that is wrong, also when the tables are not joined here.
    updateStatements(target, table, plan, rows);
    const [found, counts] = await Promise.all([
      plan.reason ? this.lookUp(source, target, definition, plan) : this.sample(target, plan, updateStatements(target, table, plan, rows)),
      count ? this.counts(source, target, plan, rows, updateStatements(target, table, plan, rows)) : Promise.resolve(null),
    ]);
    return { sql: statements.update(), method: plan.reason ? 'work' : 'inside', reason: plan.reason, match: plan.match.map((column) => column.target), set: plan.set.map((column) => column.target), rows: found, counts };
  }

  /** Reads rows of the select, by position: the names' case depends on the database. */
  private async read(side: Endpoint, sql: string, maxRows: number, timeoutMs: number): Promise<unknown[][]> {
    const { columns, rows } = await side.driver.executeQuery(side.connection, side.password, sql, [], { maxRows, timeoutMs });
    return rows.map((row) => columns.map((name) => row[name]));
  }

  private lists(target: Endpoint, plan: UpdatePlan) {
    const quote = target.driver.dialect.quoteIdentifier;
    const named = (names: string[], letter: string) => names.map((name, index) => `T.${quote(name)} AS ${letter}${index + 1}`);
    return { key: named(plan.key, 'a'), match: named(plan.match.map((column) => column.target), 'b'), before: named(plan.set.map((column) => column.target), 'c') };
  }

  private async sample(target: Endpoint, plan: UpdatePlan, statements: ReturnType<typeof updateStatements>): Promise<MigrationUpdatePreview['rows']> {
    const { key, match, before } = this.lists(target, plan);
    const after = plan.set.map((_, index) => `S.v${index + 1} AS d${index + 1}`);
    const rows = await this.read(target, statements.select([...key, ...match, ...before, ...after].join(', '), true), SAMPLE_ROWS, SAMPLE_TIMEOUT_MS);
    return rows.map((row) => {
      const values = row.map(text);
      const take = (count: number) => values.splice(0, count);
      return { key: take(key.length).join(', '), match: take(match.length), before: take(before.length), after: take(after.length) };
    });
  }

  /** The first rows of the source, and the rows of the target they match. */
  private async lookUp(source: Endpoint, target: Endpoint, definition: MigrationDefinition, plan: UpdatePlan): Promise<MigrationUpdatePreview['rows']> {
    const [table] = definition.tables;
    const { type } = target.connection;
    const columns = [...plan.match, ...plan.set];
    const { expressions, origins } = selectionOf(source, { ...table, columns });
    const cells = columns.map((column, index) => cellOf(origins[index], parseType(type, column.targetType), { trimChar: definition.options.trimChar, target: type, nullable: true }));
    const read = await this.read(source, sourceSelect(source, table, expressions), LOOKED_UP, SAMPLE_TIMEOUT_MS);
    const fresh = read.map((row) => cells.map((cell) => cell(row as CellValue[]))).filter((row) => plan.match.every((_, index) => row[index] !== null));
    if (fresh.length === 0) return [];
    const quote = target.driver.dialect.quoteIdentifier;
    const found = fresh.map((row) => `(${plan.match.map((column, index) => `T.${quote(column.target)} = ${literal(target, { column: column.target, columnType: column.targetType }, String(row[index]))}`).join(' AND ')})`);
    const { key, match, before } = this.lists(target, plan);
    const which = `CASE ${found.map((condition, index) => `WHEN ${condition} THEN ${index}`).join(' ')} END AS n`;
    const reference = `${quote(target.schema)}.${quote(table.target)}`;
    const rows = await this.read(target, `SELECT ${[...key, ...match, ...before, which].join(', ')} FROM ${reference} T WHERE ${found.join(' OR ')}`, SAMPLE_ROWS, SAMPLE_TIMEOUT_MS);
    return rows.map((row) => {
      const after = fresh[Number(row.at(-1))].slice(plan.match.length);
      const values = row.map(text);
      const take = (count: number) => values.splice(0, count);
      return { key: take(key.length).join(', '), match: take(match.length), before: take(before.length), after: after.map(text) };
    });
  }

  private async counts(source: Endpoint, target: Endpoint, plan: UpdatePlan, rows: string, statements: ReturnType<typeof updateStatements>): Promise<MigrationUpdatePreview['counts']> {
    const one = async (side: Endpoint, sql: string) => Number((await this.read(side, sql, 1, COUNT_TIMEOUT_MS))[0]?.[0] ?? 0);
    // One after the other: each reads whole tables.
    const all = await one(source, `SELECT COUNT(*) AS n FROM (${rows}) X`);
    const duplicates = await one(source, `SELECT COUNT(*) AS n FROM (${duplicateKeys(rows, plan)}) X`);
    if (plan.reason) return { source: all, duplicates, matched: null, changes: null };
    return { source: all, duplicates, matched: await one(target, statements.select('COUNT(*) AS n', false)), changes: await one(target, statements.select('COUNT(*) AS n', true)) };
  }
}
