import type { DatabaseType, MigrationActivity, MigrationColumn, MigrationCondition, MigrationLookup, MigrationOperator, MigrationOptions, MigrationRule, MigrationRuleValue, MigrationRun, MigrationTable, MigrationTablePlan, MigrationTableProgress, MigrationStats } from '@tiger-developer-platform/contracts';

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

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function bytesText(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 999.5 && unit < BYTE_UNITS.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit === 0 || value >= 99.95 ? Math.round(value) : value.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

export interface SideSpeed {
  /** Rows per second now; null when it cannot be told or the run has ended. */
  now: number | null;
  /** What the side could do if it never waited for the other one; null when it hardly waits. */
  possible: number | null;
  /** Rows per second over the whole run. */
  average: number;
  bytesPerSecond: number;
  batchMs: number | null;
}

/** Speed of one side of a run. */
export function sideSpeed(run: Pick<MigrationRun, 'activity' | 'activeMs'>, stats: MigrationStats, side: 'source' | 'target'): SideSpeed {
  const live = run.activity?.[side];
  const now = live?.rowsPerSecond ?? null;
  const busy = live?.busy ?? null;
  const rows = side === 'source' ? stats.rowsRead : stats.rowsWritten;
  const average = run.activeMs > 0 ? Math.round((rows / run.activeMs) * 1000) : 0;
  const rowBytes = stats.rowsRead > 0 ? stats.bytes / stats.rowsRead : 0;
  return {
    now,
    // Below 2 % the time is too short to tell.
    possible: now !== null && busy !== null && busy >= 0.02 && busy < 0.9 ? Math.round(now / busy) : null,
    average,
    bytesPerSecond: (now ?? average) * rowBytes,
    batchMs: stats.batches > 0 ? (side === 'source' ? stats.readMs : stats.writeMs) / stats.batches : null,
  };
}

/** What holds a copy up, in a sentence. */
export function slowerText(slower: MigrationActivity['slower']): string {
  if (slower === 'source') return 'The source is the slower side: the target waits for rows';
  if (slower === 'target') return 'The target is the slower side: rows wait to be written';
  if (slower === 'limit') return 'Held back by the speed limit';
  return '';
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

/** The same column, copied as it is. */
export const fromColumn = (column: MigrationColumn, source: { name: string; dataType: string } | undefined): MigrationColumn => ({
  ...column,
  source: source?.name ?? null,
  sourceType: source?.dataType ?? '',
  expression: null,
  fixed: null,
  rule: null,
  sequence: null,
  lookup: null,
  include: source !== undefined,
});

/** What starting the migration destroys in the target, for the question before it. */
export function destroys(plans: MigrationTablePlan[]): string[] {
  return plans.flatMap(({ exists, table }) => {
    if (!exists || table.action === 'append') return [];
    return [`${table.target}: ${table.action === 'empty' ? 'all rows are deleted' : 'dropped and created again'}`];
  });
}

/** Where a column's value comes from. */
export type OriginKind = 'none' | 'column' | 'fixed' | 'rule' | 'sql' | 'sequence' | 'lookup';

export function originOf(column: MigrationColumn): OriginKind {
  if (!column.include) return 'none';
  if (column.sequence) return 'sequence';
  if (column.lookup) return 'lookup';
  if (typeof column.fixed === 'string') return 'fixed';
  if (column.rule) return 'rule';
  if (column.expression !== null) return 'sql';
  return column.source ? 'column' : 'none';
}

export const isTextType = (type: string) => type === '' || /CHAR|TEXT|CLOB|GRAPHIC|STRING|ENUM|NAME/i.test(type);

/** Types a number of a sequence is usually kept in. */
export const isNumberType = (type: string) => /INT|NUM|DEC|SERIAL/i.test(type) && !/INTERVAL/i.test(type);

/** Types that hold true and false, also in databases without a type for it. */
export const isFlagType = (type: string) => /^(bool|bit$|bit\(1\)|tinyint\(1\)|(number|numeric|decimal)\(1(,\s*0)?\)|n?char\(1\)|n?varchar2?\(1\))/i.test(type.trim());

export const OPERATORS: Array<{ id: MigrationOperator; label: string; text?: true }> = [
  { id: 'eq', label: 'is' },
  { id: 'ne', label: 'is not' },
  { id: 'in', label: 'is one of' },
  { id: 'notIn', label: 'is none of' },
  { id: 'gt', label: 'greater than' },
  { id: 'gte', label: 'at least' },
  { id: 'lt', label: 'less than' },
  { id: 'lte', label: 'at most' },
  { id: 'between', label: 'between' },
  { id: 'startsWith', label: 'starts with', text: true },
  { id: 'endsWith', label: 'ends with', text: true },
  { id: 'contains', label: 'contains', text: true },
  { id: 'empty', label: 'is empty' },
  { id: 'notEmpty', label: 'is not empty' },
];

const hasNoValue = (operator: MigrationOperator) => operator === 'empty' || operator === 'notEmpty';

const conditionText = ({ column, operator, value, to }: MigrationCondition) =>
  `${column || '…'} ${OPERATORS.find((item) => item.id === operator)!.label}${hasNoValue(operator) ? '' : ` ${value || '…'}${operator === 'between' ? ` and ${to || '…'}` : ''}`}`;

const valueText = ({ kind, value }: MigrationRuleValue) => (kind === 'null' ? 'NULL' : kind === 'column' ? value || '…' : `"${value}"`);

/** One line that says what a rule does. */
export function ruleText(rule: MigrationRule): string {
  const cases = rule.cases.map(({ match, conditions, value }) => `if ${conditions.map(conditionText).join(match === 'any' ? ' or ' : ' and ')} → ${valueText(value)}`);
  return `${cases.join('; ')}; otherwise ${valueText(rule.otherwise)}`;
}

/** What is missing in a rule; null when it can be used. */
export function ruleProblem(rule: MigrationRule): string | null {
  if (rule.cases.length === 0) return 'Add a case.';
  for (const { conditions, value } of rule.cases) {
    if (conditions.length === 0) return 'Every case needs a condition.';
    for (const { column, columnType, operator, value: compared, to } of conditions) {
      if (!column) return 'Choose the column of every condition.';
      if (!hasNoValue(operator) && !(['eq', 'ne'].includes(operator) && isTextType(columnType)) && !compared.trim()) return `${column}: write a value to compare with.`;
      if (operator === 'between' && !to.trim()) return `${column}: write the upper limit too.`;
    }
    if (value.kind === 'column' && !value.value) return 'Choose the column a case gives.';
  }
  return rule.otherwise.kind === 'column' && !rule.otherwise.value ? 'Choose the column for "otherwise".' : null;
}

/** One line that says where a lookup finds its value. */
export const lookupText = ({ table, match, value, column }: MigrationLookup) => `${table}.${value} where ${match} is ${column}`;

/** What is missing in a lookup; null when it can be used. */
export function lookupProblem({ table, match, value, column }: MigrationLookup): string | null {
  if (!table) return 'Choose the table to look in.';
  if (!match) return 'Choose the column to compare.';
  if (!column) return 'Choose the source column.';
  return value ? null : 'Choose the column to take.';
}

/** Target columns that refuse NULL and get no value. */
export function missingColumns({ exists, table, targetColumns }: MigrationTablePlan): string[] {
  if (!exists || table.action === 'recreate') return [];
  const filled = new Set(table.columns.filter((column) => originOf(column) !== 'none').map((column) => column.target));
  return targetColumns.filter((column) => !column.nullable && !column.hasDefault && !filled.has(column.name)).map((column) => column.name);
}

/** Source columns no target column takes its value from; for a rule or expression as far as it can be told. */
export function unusedColumns({ table, sourceColumns }: MigrationTablePlan): string[] {
  const used = table.columns.filter((column) => originOf(column) !== 'none');
  const inRules = new Set(used.flatMap(({ rule }) => (rule ? [...rule.cases.flatMap((item) => [...item.conditions.map((condition) => condition.column), item.value]), rule.otherwise] : [])).map((item) => (typeof item === 'string' ? item : item.kind === 'column' ? item.value : '')));
  return sourceColumns.map((column) => column.name).filter((name) => !inRules.has(name) && !used.some((column) => (originOf(column) === 'lookup' && column.lookup!.column === name) || ((originOf(column) === 'column' || originOf(column) === 'sql') && column.source === name) || (originOf(column) === 'sql' && column.expression!.toLowerCase().includes(name.toLowerCase()))));
}

/** What keeps a table's mapping from being used; null when it is complete. */
export function mappingProblem(table: MigrationTable): string | null {
  const used = table.columns.filter((column) => column.include);
  if (used.length === 0) return `${table.target}: give at least one column a value.`;
  const names = new Set<string>();
  for (const column of used) {
    const kind = originOf(column);
    if (!column.target.trim()) return `${table.target}: a column has no name.`;
    if (names.has(column.target)) return `${table.target}: two columns are called ${column.target}.`;
    names.add(column.target);
    if (kind === 'none') return `${table.target}.${column.target}: choose where its value comes from.`;
    if (kind === 'sql' && !column.expression!.trim()) return `${table.target}.${column.target}: write the SQL expression.`;
    const problem = kind === 'rule' ? ruleProblem(column.rule!) : kind === 'lookup' ? lookupProblem(column.lookup!) : null;
    if (problem) return `${table.target}.${column.target}: ${problem}`;
  }
  return null;
}

/** Why the migration cannot start yet; null when it can. */
export function startProblem(plans: MigrationTablePlan[], options: MigrationOptions): string | null {
  if (plans.length === 0) return 'Select tables to copy.';
  const failed = plans.find((plan) => plan.error);
  if (failed) return `${failed.table.source ?? failed.table.target}: ${failed.error}`;
  const seen = new Set<string>();
  for (const { table, exists } of plans) {
    const incomplete = mappingProblem(table);
    if (incomplete) return incomplete;
    if (seen.has(table.target)) return `${table.target} is the target of two tables.`;
    seen.add(table.target);
    if (options.writeMode !== 'insert' && !exists && !table.columns.some((column) => column.include && column.key)) return `${table.target}: rows can only be skipped or updated by a key. Mark the key columns, or add all rows.`;
  }
  return null;
}

/** `lost`: columns of an earlier mapping that could not be used again. */
export type MappedPlan = MigrationTablePlan & { lost?: string[] };

/**
 * Puts the choices of an earlier mapping on a table that was looked at again.
 * For another table (`otherTable`) columns of the same name are matched first;
 * rules, lookups, fixed values and expressions stay with the columns that have them, sequences do not.
 */
export function withChoices(plan: MigrationTablePlan, earlier: MigrationTable, { sameType = true, keepStatements = true, otherTable = false } = {}): MappedPlan {
  if (plan.error) return plan;
  const types = new Map(plan.sourceColumns.map((column) => [column.name, column.dataType]));
  const creates = !plan.exists || plan.table.action === 'recreate';
  /** The choice with the types of today's source; null when its column is gone. */
  const usable = (column: MigrationColumn): MigrationColumn | null => {
    const kind = originOf(column);
    if ((kind === 'column' || kind === 'none') && column.source && !types.has(column.source)) return null;
    if (kind === 'lookup' && !types.has(column.lookup!.column)) return null;
    const typed = <T extends { columnType: string }>(item: T, name: string): T => ({ ...item, columnType: types.get(name) ?? item.columnType });
    const rule = column.rule && {
      cases: column.rule.cases.map((item) => ({ ...item, conditions: item.conditions.map((condition) => typed(condition, condition.column)), value: typed(item.value, item.value.value) })),
      otherwise: typed(column.rule.otherwise, column.rule.otherwise.value),
    };
    const lookup = column.lookup && typed(column.lookup, column.lookup.column);
    return { ...column, rule, lookup, sourceType: types.get(column.source ?? '') ?? column.sourceType };
  };

  let columns: MigrationColumn[];
  if (creates) {
    const planned = new Map(plan.table.columns.map((column) => [column.source, column]));
    const kept = earlier.columns.flatMap((column) => {
      const choice = column.include || column.source ? usable(column) : null;
      return choice ? [sameType ? choice : { ...choice, targetType: planned.get(choice.source)?.targetType ?? choice.targetType }] : [];
    });
    const known = new Set(earlier.columns.map((column) => column.source));
    columns = [...kept, ...plan.table.columns.filter((column) => !known.has(column.source))];
  } else {
    const byTarget = (include: boolean) => new Map(earlier.columns.filter((column) => column.include === include).map((column) => [column.target.toLowerCase(), column]));
    const filled = byTarget(true);
    const empty = byTarget(false);
    const taken = new Set(earlier.columns.filter((column) => column.include).map((column) => column.source));
    columns = plan.table.columns.map((column) => {
      const before = filled.get(column.target.toLowerCase());
      const choice = before && usable(before);
      // A sequence belongs to the table it was chosen for.
      if (otherTable && before && originOf(before) === 'sequence') return column;
      if (otherTable && column.source && (!before || originOf(before) === 'column')) return column;
      if (choice) return { ...choice, target: column.target, targetType: column.targetType, nullable: column.nullable, key: column.key };
      // Left empty on purpose, or its source column goes elsewhere.
      if (before || (!otherTable && empty.has(column.target.toLowerCase())) || taken.has(column.source)) return { ...column, source: null, sourceType: '', include: false };
      return column;
    });
  }
  const action = plan.table.action === 'recreate' ? 'recreate' : earlier.action === 'recreate' ? 'append' : earlier.action;
  const statements = creates && keepStatements && sameType;
  const names = new Set(columns.filter((column) => column.include).map((column) => column.target.toLowerCase()));
  const lost = earlier.columns.filter((column) => column.include && !names.has(column.target.toLowerCase()) && !(otherTable && ['column', 'sequence'].includes(originOf(column)))).map((column) => column.target);
  return { ...plan, lost, table: { ...plan.table, where: earlier.where, action, columns, ddl: statements ? earlier.ddl : null, after: statements ? earlier.after : creates ? plan.table.after : [] } };
}
