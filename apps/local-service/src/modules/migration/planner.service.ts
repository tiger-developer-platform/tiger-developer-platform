import { BadRequestException, Injectable } from '@nestjs/common';
import type { DatabaseType, MigrationCheck, MigrationColumn, MigrationEndpoint, MigrationPreview, MigrationTable, MigrationTablePlan, PlanMigrationPayload } from '@tiger-developer-platform/contracts';

import { ConnectionContextService } from '../database/drivers/connection-context.service';
import { assertWritable } from '../database/drivers/read-only';
import { errorText } from '../database/drivers/transaction-sessions.service';
import { columnsOf, createTable, estimateRows, indexesOf, rangeKeyOf, rowsOf, type CatalogColumn, type Endpoint } from './catalog';
import { lossOf, parseType, renderType, targetName } from '../database/drivers/bulk/column-types';
import { cellOf, included, selectionOf, type Origin } from './selection';
import { checkLookups, Lookup } from './lookups';
import { sequenceProblem } from './sequences';
import { countSql, fromClause, sourceSelect } from './source-sql';
import { createIndexDdl, createTableDdl } from './target-ddl';
import type { CellValue } from '../database/drivers/bulk/values';

const PREVIEW_ROWS = 50;
const PREVIEW_TIMEOUT_MS = 60_000;
/** Tables looked at together. */
const PLAN_LANES = 4;

/** Copied columns whose type holds less than the source's. */
function lossesOf(from: DatabaseType, to: DatabaseType, table: MigrationTable): string[] {
  return included(table).flatMap((column) => {
    if (column.sequence || column.lookup || typeof column.fixed === 'string' || column.rule || column.expression?.trim() || !column.source) return [];
    const loss = lossOf(parseType(from, column.sourceType), parseType(to, column.targetType));
    return loss ? [`${column.source} (${column.sourceType} → ${column.targetType}): ${loss}.`] : [];
  });
}

/** The first mistake in a mapping that can be told without reading rows, such as a fixed text for a number. */
export function mappingProblem(source: Endpoint, target: Endpoint, table: MigrationTable): string | null {
  let current = '';
  try {
    const { expressions, origins } = selectionOf(source, table);
    sourceSelect(source, table, expressions);
    included(table).forEach((column, index) => {
      current = `${column.target}: `;
      cellOf(origins[index], parseType(target.connection.type, column.targetType), { trimChar: true, target: target.connection.type, nullable: column.nullable });
    });
    return null;
  } catch (error) {
    return `${current}${errorText(error)}`;
  }
}

/** Values as the target gets them where that differs from what is read: rules, fixed values, true and false. */
function previewCell(origin: Origin, database: DatabaseType, column: MigrationColumn): (row: CellValue[]) => unknown {
  const type = parseType(database, column.targetType);
  const convert = (item: Origin): ((row: CellValue[]) => unknown) => {
    if (item.from === 'rule') {
      const cases = item.cases.map(convert);
      return (row) => cases[Number(row[item.index])](row);
    }
    // Not taken from the sequence just to be shown.
    if (item.from === 'sequence') return () => `next of ${item.name}`;
    if (item.from === 'cell' && type.kind !== 'boolean') return (row) => row[item.index];
    const cell = cellOf(item, type, { trimChar: true, target: database, nullable: column.nullable });
    return (row) => {
      try {
        return cell(row);
      } catch (error) {
        return `⚠ ${errorText(error)}`;
      }
    };
  };
  return convert(origin);
}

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
            plans[index] = await this.planTable(source, target, draft, found !== undefined, found !== undefined && (table.recreate ?? false), payload.naming);
          } catch (error) {
            plans[index] = { table: draft, exists: found !== undefined, ddl: '', targetColumns: [], sourceColumns: [], estimatedRows: null, method: 'stream', warnings: [], error: errorText(error) };
          }
        }
      }),
    );
    return plans;
  }

  private async planTable(source: Endpoint, target: Endpoint, table: MigrationTable, exists: boolean, recreate: boolean, naming: PlanMigrationPayload['naming']): Promise<MigrationTablePlan> {
    const creates = !exists || recreate;
    const [from, to, indexes, estimatedRows] = await Promise.all([
      table.source ? columnsOf(source, table.source) : this.queryColumns(source, table),
      exists ? columnsOf(target, table.target) : Promise.resolve([]),
      table.source && creates ? indexesOf(source, table.source) : Promise.resolve([]),
      table.source ? estimateRows(source, table.source) : Promise.resolve(null),
    ]);
    if (from.length === 0) throw new Error('The source has no columns, or was not found.');
    const targetType = target.connection.type;

    const columns = creates
      ? from.map(
          (column): MigrationColumn => ({
            source: column.name,
            expression: null,
            sourceType: column.dataType,
            target: targetName(column.name, targetType, naming),
            targetType: renderType(targetType, parseType(source.connection.type, column.dataType), column.isPrimaryKey),
            nullable: column.nullable,
            key: column.isPrimaryKey,
            include: true,
          }),
        )
      : // Columns the target computes itself are not offered.
        to.filter((column) => !column.generated).map((column): MigrationColumn => {
          const match = from.find((item) => item.name === column.name) ?? from.find((item) => item.name.toLowerCase() === column.name.toLowerCase());
          return {
            source: match?.name ?? null,
            expression: null,
            sourceType: match?.dataType ?? '',
            target: column.name,
            targetType: column.dataType,
            nullable: column.nullable,
            key: column.isPrimaryKey,
            include: match !== undefined,
          };
        });
    if (columns.length === 0) throw new Error(`${table.target} has no columns that can be written.`);
    table.columns = columns;
    if (recreate) table.action = 'recreate';

    if (creates) table.after = createIndexDdl(targetType, target.driver.dialect, target.schema, table.target, columns, indexes);
    return {
      table,
      exists,
      ddl: this.ddl(target, table),
      targetColumns: to.map((column) => ({ name: column.name, dataType: column.dataType, nullable: column.nullable, hasDefault: column.defaultValue !== null || column.generated || column.numbered, key: column.isPrimaryKey, generated: column.generated, numbered: column.numbered })),
      sourceColumns: from.map((column) => ({ name: column.name, dataType: column.dataType })),
      estimatedRows,
      method: table.source && (await rangeKeyOf(source, table.source, from).catch(() => null)) ? 'ranges' : 'stream',
      warnings: lossesOf(source.connection.type, targetType, table),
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
      numbered: false,
    }));
  }

  /** CREATE TABLE for columns the user changed. */
  async createDdl(target: MigrationEndpoint, table: MigrationTable): Promise<string> {
    return this.ddl(await this.endpoint(target), table);
  }

  /** Runs the CREATE TABLE, so that the mapping can be made with the real table. */
  async create(targetRef: MigrationEndpoint, table: MigrationTable): Promise<void> {
    const target = await this.endpoint(targetRef);
    assertWritable(target.connection);
    await createTable(target, table);
  }

  async check(sourceRef: MigrationEndpoint, targetRef: MigrationEndpoint, table: MigrationTable): Promise<MigrationCheck> {
    const [source, target] = await Promise.all([this.endpoint(sourceRef), this.endpoint(targetRef)]);
    const lookups = await checkLookups(target, table);
    return { warnings: [...lossesOf(source.connection.type, target.connection.type, table), ...lookups.warnings], problem: mappingProblem(source, target, table) ?? (await sequenceProblem(target, table)) ?? lookups.problem };
  }

  /** First rows a table's copy would read, and how many there are. */
  async preview(sourceRef: MigrationEndpoint, targetRef: MigrationEndpoint, table: MigrationTable, count: boolean): Promise<MigrationPreview> {
    const [source, target] = await Promise.all([this.endpoint(sourceRef), this.endpoint(targetRef)]);
    const { expressions, origins } = selectionOf(source, table);
    const used = included(table);
    const inputs = used.map((column) => {
      if (column.sequence || typeof column.fixed === 'string') return [];
      if (column.lookup) return [column.lookup.column];
      if (column.rule) return [...new Set(column.rule.cases.flatMap((item) => item.conditions.map((condition) => condition.column)))];
      return column.expression?.trim() && column.source ? [column.source] : [];
    });
    // Read after the selection, only to be shown beside the result.
    const shown = [...new Set(inputs.flat())];
    const sql = sourceSelect(source, table, [...expressions, ...shown.map((name) => `T.${source.driver.dialect.quoteIdentifier(name)}`)]);
    const cells = used.map((column, index) => previewCell(origins[index], target.connection.type, column));
    const [{ columns, rows }, counted] = await Promise.all([
      source.driver.executeQuery(source.connection, source.password, sql, [], { maxRows: PREVIEW_ROWS, timeoutMs: PREVIEW_TIMEOUT_MS }),
      count ? rowsOf(source, countSql(source, table)) : Promise.resolve(null),
    ]);
    const cellRows = rows.map((row) => columns.map((name) => row[name] as CellValue));
    for (const [index, { lookup }] of used.entries()) {
      const origin = origins[index];
      if (!lookup || origin.from !== 'lookup') continue;
      const found = await (await Lookup.open(target, lookup)).find(cellRows.map((row) => row[origin.index]));
      const results = new Map(cellRows.map((row, position) => [row, found[position]]));
      cells[index] = (row) => {
        const value = results.get(row) ?? null;
        return value instanceof Error ? `⚠ ${value.message}` : value;
      };
    }
    const text = (value: unknown) => (value === null || value === undefined ? null : typeof value === 'object' ? JSON.stringify(value) : String(value).slice(0, 500));
    return {
      sql,
      columns: used.map((column) => column.target),
      rows: cellRows.map((row) => cells.map((cell) => text(cell(row)))),
      inputs,
      before: rows.map((row) => inputs.map((names) => names.map((name) => text(row[columns[expressions.length + shown.indexOf(name)]])))),
      count: counted ? Number(counted[0]?.n) : null,
    };
  }
}
