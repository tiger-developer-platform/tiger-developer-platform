import type { DatabaseType, MigrationColumn, MigrationOptions, MigrationRun, MigrationTable, MigrationTablePlan, MigrationTableProgress } from '@tiger-developer-platform/contracts';

export const DEFAULT_MIGRATION_OPTIONS: MigrationOptions = {
  writeMode: 'insert',
  parallel: 4,
  batchRows: 5000,
  rowsPerSecond: 0,
  maxErrors: 0,
  trimChar: true,
  verify: true,
  readUncommitted: false,
};

/** Databases rows can be copied from and to. */
export const canMigrate = (type: DatabaseType) => type !== 'mongodb';

/** Databases where reading without waiting for locks is a choice; the others never wait, or never read that way. */
export const hasReadUncommitted = (type: DatabaseType | undefined) => type === 'mssql' || type === 'db2' || type === 'mysql' || type === 'mariadb';

/** Part of a run that is done, 0–1; null when it cannot be told. Tables count by their rows. */
export function runFraction(progress: MigrationTableProgress[]): number | null {
  let total = 0;
  let done = 0;
  for (const table of progress) {
    const ended = table.status === 'done';
    const fraction = ended ? 1 : (table.fraction ?? (table.status === 'waiting' ? 0 : table.estimatedRows ? Math.min(0.99, table.read / table.estimatedRows) : null));
    if (fraction === null) {
      if (progress.length === 1) return null;
    }
    const weight = Math.max(1, ended ? table.read : (table.estimatedRows ?? 1));
    total += weight;
    done += weight * (fraction ?? 0);
  }
  return total ? done / total : null;
}

/** Milliseconds left, by the speed so far; null at the beginning. */
export function remainingMs(run: Pick<MigrationRun, 'progress' | 'activeMs' | 'status'>): number | null {
  const fraction = runFraction(run.progress);
  // Tables that have not begun have no estimate yet.
  if (run.status !== 'running' || fraction === null || fraction < 0.02 || run.activeMs < 5000 || run.progress.some((table) => table.status === 'waiting')) return null;
  return (run.activeMs * (1 - fraction)) / fraction;
}

export function durationText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

export const countText = (count: number) => count.toLocaleString('en-US');

/** 1.2M: for places where the exact number does not matter. */
export const aboutText = (count: number) => (count < 1000 ? String(count) : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(count));

export interface ExpressionPreset {
  label: string;
  expression: string;
}

/** Usual conversions of old tables, written for the source database. `name` is the quoted column. */
export function expressionPresets(database: DatabaseType, column: Pick<MigrationColumn, 'sourceType'>, name: string): ExpressionPreset[] {
  const number = /^(DEC|NUM|INT|BIGINT|SMALLINT)/i.test(column.sourceType);
  const text = /CHAR|TEXT|CLOB|GRAPHIC/i.test(column.sourceType);
  const presets: ExpressionPreset[] = [];
  if (database === 'db2i' || database === 'db2') {
    if (number) {
      presets.push(
        { label: 'Date from YYYYMMDD', expression: `CASE WHEN ${name} BETWEEN 10101 AND 99991231 THEN DATE(TIMESTAMP_FORMAT(DIGITS(DECIMAL(${name}, 8, 0)), 'YYYYMMDD')) END` },
        { label: 'Date from CYYMMDD', expression: `CASE WHEN ${name} > 0 THEN DATE(TIMESTAMP_FORMAT(DIGITS(DECIMAL(${name} + 19000000, 8, 0)), 'YYYYMMDD')) END` },
        { label: 'Time from HHMMSS', expression: `TIME(TIMESTAMP_FORMAT('20000101' CONCAT DIGITS(DECIMAL(${name}, 6, 0)), 'YYYYMMDDHH24MISS'))` },
      );
    }
    if (text && database === 'db2i') presets.push({ label: 'Text in Turkish EBCDIC (CCSID 1026)', expression: `CAST(CAST(${name} AS CHAR(${/\((\d+)/.exec(column.sourceType)?.[1] ?? '50'}) FOR BIT DATA) AS CHAR(${/\((\d+)/.exec(column.sourceType)?.[1] ?? '50'}) CCSID 1026)` });
  }
  if (database === 'oracle' && number) presets.push({ label: 'Date from YYYYMMDD', expression: `CASE WHEN ${name} > 0 THEN TO_DATE(TO_CHAR(${name}), 'YYYYMMDD') END` });
  if (database === 'mssql' && number) presets.push({ label: 'Date from YYYYMMDD', expression: `TRY_CONVERT(date, CONVERT(varchar(8), ${name}), 112)` });
  if (database === 'postgresql' && number) presets.push({ label: 'Date from YYYYMMDD', expression: `CASE WHEN ${name} > 0 THEN to_date(${name}::text, 'YYYYMMDD') END` });
  if ((database === 'mysql' || database === 'mariadb') && number) presets.push({ label: 'Date from YYYYMMDD', expression: `STR_TO_DATE(NULLIF(${name}, 0), '%Y%m%d')` });
  if (text) presets.push({ label: 'Trim spaces', expression: `TRIM(${name})` }, { label: 'Blank text as NULL', expression: `NULLIF(TRIM(${name}), '')` }, { label: 'Upper case', expression: `UPPER(${name})` });
  presets.push({ label: 'NULL as a fixed value', expression: `COALESCE(${name}, ${text ? "'-'" : '0'})` });
  return presets;
}

/** What starting the migration destroys in the target, for the question before it. */
export function destroys(plans: MigrationTablePlan[]): string[] {
  return plans.flatMap(({ exists, table }) => {
    if (!exists || table.action === 'append') return [];
    return [`${table.target}: ${table.action === 'empty' ? 'all rows are deleted' : 'dropped and created again'}`];
  });
}

/** Why the migration cannot start yet; null when it can. */
export function startProblem(plans: MigrationTablePlan[], options: MigrationOptions): string | null {
  if (plans.length === 0) return 'Select tables to copy.';
  const failed = plans.find((plan) => plan.error);
  if (failed) return `${failed.table.source ?? failed.table.target}: ${failed.error}`;
  const seen = new Set<string>();
  for (const { table, exists } of plans) {
    if (!table.columns.some((column) => column.include)) return `${table.target}: select at least one column.`;
    const empty = table.columns.find((column) => column.include && (!column.target.trim() || (!column.source && !column.expression?.trim())));
    if (empty) return `${table.target}: column "${empty.target || empty.source || ''}" needs a name and a source.`;
    if (seen.has(table.target)) return `${table.target} is the target of two tables.`;
    seen.add(table.target);
    if (options.writeMode !== 'insert' && !exists && !table.columns.some((column) => column.include && column.key)) return `${table.target}: rows can only be skipped or updated by a key. Mark the key columns, or add all rows.`;
  }
  return null;
}

/** Tables of an earlier definition as plans, to change them before running again. */
export const asPlan = (table: MigrationTable): MigrationTablePlan => ({ table, exists: false, ddl: table.ddl ?? '', targetColumns: [], estimatedRows: null, method: 'stream', warnings: [], error: null });

/** Puts the choices of an earlier migration on a table that was looked at again. */
export function withChoices(plan: MigrationTablePlan, earlier: MigrationTable): MigrationTablePlan {
  if (plan.error) return plan;
  const known = new Map(earlier.columns.map((column) => [column.source ?? `=${column.target}`, column]));
  const targets = new Set(plan.targetColumns.map((column) => column.name));
  const columns = plan.table.columns.map((column) => {
    const before = known.get(column.source ?? '');
    if (!before) return column;
    const usable = !plan.exists || targets.has(before.target);
    return { ...column, expression: before.expression, include: before.include && usable, ...(usable && { target: before.target }), ...(!plan.exists && { targetType: before.targetType, nullable: before.nullable, key: before.key }) };
  });
  const added = earlier.columns.filter((column) => column.source === null && (!plan.exists || targets.has(column.target)));
  return { ...plan, table: { ...plan.table, where: earlier.where, action: earlier.action, columns: [...columns, ...added], ddl: earlier.ddl, after: plan.exists ? [] : earlier.after } };
}
