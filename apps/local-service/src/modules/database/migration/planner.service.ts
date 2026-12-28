import { BadRequestException, Injectable } from '@nestjs/common';
import type { MigrationColumn, MigrationEndpoint, MigrationPreview, MigrationTable, MigrationTablePlan, PlanMigrationPayload } from '@tiger-developer-platform/contracts';

import { ConnectionContextService } from '../drivers/connection-context.service';
import { errorText } from '../drivers/transaction-sessions.service';
import { columnsOf, estimateRows, indexesOf, rangeKeyOf, rowsOf, type CatalogColumn, type Endpoint } from './catalog';
import { lossOf, parseType, renderType, targetName } from './column-types';
import { countSql, fromClause, sourceSelect } from './source-sql';
import { createIndexDdl, createTableDdl } from './target-ddl';

const PREVIEW_ROWS = 50;
const PREVIEW_TIMEOUT_MS = 60_000;
/** Tables looked at together. */
const PLAN_LANES = 4;

/** Works out how tables of one database are made and filled in another. Changes nothing. */
@Injectable()
export class MigrationPlannerService {
  constructor(private readonly contexts: ConnectionContextService) {}

  async endpoint({ connectionId, schema }: MigrationEndpoint): Promise<Endpoint> {
    const context = await this.contexts.resolve(connectionId);
    if (!context.driver.bulk) throw new BadRequestException('Data migration is not available for this database.');
    return { ...context, schema, bulk: context.driver.bulk };
  }

  async plan(payload: PlanMigrationPayload): Promise<MigrationTablePlan[]> {
    const [source, target] = await Promise.all([this.endpoint(payload.source), this.endpoint(payload.target)]);
    const existing = await target.driver.getTables(target.connection, target.password, target.schema);
    const plans: MigrationTablePlan[] = [];
    const queue = payload.tables.map((table, index) => ({ table, index }));
    await Promise.all(
      Array.from({ length: Math.min(PLAN_LANES, queue.length) }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const { table, index } = next;
          const wanted = table.target?.trim() || targetName(table.source ?? 'query_result', target.connection.type, payload.naming);
          const found = existing.find((item) => item.name === wanted) ?? (table.target ? undefined : existing.find((item) => item.name.toLowerCase() === wanted.toLowerCase()));
          const draft: MigrationTable = { id: String(index), source: table.source ?? null, query: table.query ?? null, where: '', target: found?.name ?? wanted, action: 'append', columns: [], ddl: null, after: [] };
          try {
            if (found?.type === 'view') throw new Error(`${found.name} is a view in the target.`);
            plans[index] = await this.planTable(source, target, draft, found !== undefined, payload.naming);
          } catch (error) {
            plans[index] = { table: draft, exists: found !== undefined, ddl: '', targetColumns: [], estimatedRows: null, method: 'stream', warnings: [], error: errorText(error) };
          }
        }
      }),
    );
    return plans;
  }

  private async planTable(source: Endpoint, target: Endpoint, table: MigrationTable, exists: boolean, naming: PlanMigrationPayload['naming']): Promise<MigrationTablePlan> {
    const [from, to, indexes, estimatedRows] = await Promise.all([
      table.source ? columnsOf(source, table.source) : this.queryColumns(source, table),
      exists ? columnsOf(target, table.target) : Promise.resolve([]),
      table.source && !exists ? indexesOf(source, table.source) : Promise.resolve([]),
      table.source ? estimateRows(source, table.source) : Promise.resolve(null),
    ]);
    if (from.length === 0) throw new Error('The source has no columns, or was not found.');
    const targetType = target.connection.type;
    const warnings: string[] = [];

    const columns = from.map((column): MigrationColumn => {
      const name = targetName(column.name, targetType, naming);
      const match = to.find((item) => item.name === column.name) ?? to.find((item) => item.name.toLowerCase() === column.name.toLowerCase());
      const type = parseType(source.connection.type, column.dataType);
      return {
        source: column.name,
        expression: null,
        sourceType: column.dataType,
        target: match?.name ?? name,
        targetType: match?.dataType ?? renderType(targetType, type, column.isPrimaryKey),
        nullable: match ? match.nullable : column.nullable,
        key: match ? match.isPrimaryKey : column.isPrimaryKey,
        // The target computes the value itself, or has no such column.
        include: exists ? match !== undefined && !match.generated : true,
      };
    });
    table.columns = columns;

    for (const column of columns) {
      if (!column.include) {
        if (exists) warnings.push(`${column.source}: the target has no such column that can be written; it is left out.`);
        continue;
      }
      const loss = lossOf(parseType(source.connection.type, column.sourceType), parseType(targetType, column.targetType));
      if (loss) warnings.push(`${column.source} (${column.sourceType} → ${column.targetType}): ${loss}.`);
    }
    for (const column of to) {
      if (!column.nullable && column.defaultValue === null && !column.generated && !columns.some((item) => item.include && item.target === column.name)) {
        warnings.push(`${column.name}: the target needs a value, and the source has no such column. Give an expression for it.`);
      }
    }

    if (!exists) table.after = createIndexDdl(targetType, target.driver.dialect, target.schema, table.target, columns, indexes);
    return {
      table,
      exists,
      ddl: this.ddl(target, table),
      targetColumns: to.map((column) => ({ name: column.name, dataType: column.dataType, nullable: column.nullable, hasDefault: column.defaultValue !== null || column.generated, key: column.isPrimaryKey })),
      estimatedRows,
      method: table.source && (await rangeKeyOf(source, table.source, from).catch(() => null)) ? 'ranges' : 'stream',
      warnings,
      error: null,
    };
  }

  private ddl = (target: Endpoint, table: MigrationTable) => createTableDdl(target.connection.type, target.driver.dialect, target.schema, table.target, table.columns);

  /** Columns of a query, with the types the database reports for its result; else what its first rows look like. */
  private async queryColumns(source: Endpoint, table: MigrationTable): Promise<CatalogColumn[]> {
    const { columns, columnTypes, rows } = await source.driver.executeQuery(source.connection, source.password, `SELECT * FROM ${fromClause(source, table)}`, [], {
      maxRows: 200,
      timeoutMs: PREVIEW_TIMEOUT_MS,
    });
    const guess = (name: string) => {
      const values = rows.map((row) => row[name]).filter((value) => value !== null && value !== undefined);
      if (values.length === 0 || !values.every((value) => typeof value === 'number' || typeof value === 'bigint')) return 'TEXT';
      return values.every((value) => typeof value === 'bigint' || Number.isInteger(value)) ? 'BIGINT' : 'DOUBLE PRECISION';
    };
    return columns.map((name, index) => ({
      name,
      dataType: columnTypes?.[index] ?? guess(name),
      nullable: true,
      defaultValue: null,
      isPrimaryKey: false,
      isForeignKey: false,
      position: index + 1,
      generated: false,
    }));
  }

  /** CREATE TABLE for columns the user changed. */
  async createDdl(target: MigrationEndpoint, table: MigrationTable): Promise<string> {
    return this.ddl(await this.endpoint(target), table);
  }

  /** First rows a table's copy would read, and how many there are. */
  async preview(sourceRef: MigrationEndpoint, table: MigrationTable, count: boolean): Promise<MigrationPreview> {
    const source = await this.endpoint(sourceRef);
    const sql = sourceSelect(source, table);
    const included = table.columns.filter((column) => column.include);
    const [{ columns, rows }, counted] = await Promise.all([
      source.driver.executeQuery(source.connection, source.password, sql, [], { maxRows: PREVIEW_ROWS, timeoutMs: PREVIEW_TIMEOUT_MS }),
      count ? rowsOf(source, countSql(source, table)) : Promise.resolve(null),
    ]);
    const text = (value: unknown) => (value === null || value === undefined ? null : typeof value === 'object' ? JSON.stringify(value) : String(value).slice(0, 500));
    return {
      sql,
      columns: included.map((column) => column.target),
      rows: rows.map((row) => columns.map((name) => text(row[name]))),
      count: counted ? Number(counted[0]?.n) : null,
    };
  }
}
