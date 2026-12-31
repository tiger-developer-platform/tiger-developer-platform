import type { DatabaseType, MigrationColumn, MigrationDefinition, MigrationOptions, MigrationTablePlan, MigrationUpdate } from '@tiger-developer-platform/contracts';

import type { SchemaRef } from '../../../core/api/databases.ts';
import { DEFAULT_MIGRATION_OPTIONS, originOf, ruleProblem } from './migration.ts';

/** An update migration while it is prepared. */
export interface UpdateDraft {
  name: string;
  /** Source table; null when `query` is used. */
  source: string | null;
  query: string | null;
  where: string;
  target: string;
  /** The columns that find the rows (`match`) and those that are written. */
  columns: MigrationColumn[];
  update: MigrationUpdate;
  options: MigrationOptions;
}

export const newUpdate = (patch: Partial<UpdateDraft> = {}): UpdateDraft => ({
  name: '',
  source: null,
  query: null,
  where: '',
  target: '',
  columns: [],
  update: { targetWhere: '', duplicates: 'stop', orderBy: null, orderType: '', skipSame: true, keepOld: false, rowsPerPart: 1_000_000 },
  options: DEFAULT_MIGRATION_OPTIONS,
  ...patch,
});

export const newColumn = (match: boolean): MigrationColumn => ({ source: null, expression: null, fixed: null, rule: null, sourceType: '', target: '', targetType: '', nullable: true, key: false, include: true, match });

/** ClickHouse has no update that joins tables. */
export const canUpdate = (type: DatabaseType) => type !== 'mongodb' && type !== 'clickhouse';

export const matchesOf = (draft: UpdateDraft) => draft.columns.filter((column) => column.match);
export const writtenOf = (draft: UpdateDraft) => draft.columns.filter((column) => !column.match);

/** The columns with the types the tables have today. */
export function typedColumns(columns: MigrationColumn[], plan: Pick<MigrationTablePlan, 'sourceColumns' | 'targetColumns'>): MigrationColumn[] {
  const from = new Map(plan.sourceColumns.map((column) => [column.name, column.dataType]));
  return columns.map((column) => {
    const target = plan.targetColumns.find((item) => item.name === column.target);
    return { ...column, sourceType: from.get(column.source ?? '') ?? column.sourceType, ...(target && { targetType: target.dataType, nullable: target.nullable, key: target.key }) };
  });
}

/** What keeps the update from being run; null when it is complete. */
export function updateProblem(draft: UpdateDraft, plan: Pick<MigrationTablePlan, 'sourceColumns' | 'targetColumns'>): string | null {
  const sources = new Set(plan.sourceColumns.map((column) => column.name));
  const targets = new Map(plan.targetColumns.map((column) => [column.name, column]));
  const matches = matchesOf(draft);
  const written = writtenOf(draft);
  if (matches.length === 0) return 'Choose the columns that find the rows.';
  if (written.length === 0) return 'Add a column to update.';
  const seen = new Set<string>();
  for (const column of [...matches, ...written]) {
    const kind = originOf(column);
    if (!column.target) return column.match ? 'Choose the target column that finds the rows.' : 'Choose the column to update.';
    if (!targets.has(column.target)) return `${column.target} is not a column of ${draft.target}.`;
    if (seen.has(column.target)) return `${column.target} is used twice.`;
    seen.add(column.target);
    if (kind === 'none') return `${column.target}: choose ${column.match ? 'the source column it is compared with' : 'its new value'}.`;
    if (kind === 'column' && !sources.has(column.source!)) return `${column.source} is not a column of the source.`;
    if (kind === 'sql' && !column.expression!.trim()) return `${column.target}: write the SQL expression.`;
    const problem = kind === 'rule' && ruleProblem(column.rule!);
    if (problem) return `${column.target}: ${problem}`;
  }
  const { duplicates, orderBy, keepOld } = draft.update;
  if ((duplicates === 'highest' || duplicates === 'lowest') && !orderBy) return 'Choose the column that decides between duplicates.';
  if (keepOld && !plan.targetColumns.some((column) => column.key)) return `${draft.target} has no primary key: its old values cannot be kept.`;
  if (keepOld && written.some((column) => targets.get(column.target)!.key)) return 'The old values cannot be kept when the primary key is changed.';
  return null;
}

export function definitionOf(draft: UpdateDraft, source: SchemaRef, target: SchemaRef, plan: Pick<MigrationTablePlan, 'sourceColumns' | 'targetColumns'>): MigrationDefinition {
  const { orderBy } = draft.update;
  return {
    name: draft.name,
    source,
    target,
    tables: [{ id: '0', source: draft.query === null ? draft.source : null, query: draft.query, where: draft.where, target: draft.target, action: 'append', columns: typedColumns(draft.columns, plan), ddl: null, after: [] }],
    options: draft.options,
    update: { ...draft.update, orderType: plan.sourceColumns.find((column) => column.name === orderBy)?.dataType ?? '' },
  };
}

/** The draft of a saved mapping or an earlier run. */
export function draftOf({ name, tables: [table], options, update }: MigrationDefinition): UpdateDraft {
  return newUpdate({ name, source: table.source, query: table.query, where: table.where, target: table.target, columns: table.columns, options, ...(update && { update }) });
}

/** The update in one sentence; what is not chosen yet is an ellipsis. */
export function updateSentence(draft: UpdateDraft): string {
  const from = draft.query !== null ? 'the query' : draft.source || '…';
  const given = (column: MigrationColumn): string => {
    const kind = originOf(column);
    if (kind === 'fixed') return `"${column.fixed}"`;
    if (kind === 'sql') return column.expression || '…';
    if (kind === 'rule') return 'the value of its rule';
    return `${from}.${column.source ?? '…'}`;
  };
  const matches = matchesOf(draft).map((column) => `${column.target || '…'} = ${given(column)}`);
  const written = writtenOf(draft).map((column) => `${column.target || '…'} becomes ${given(column)}${column.onlyEmpty ? ' where it is empty' : ''}`);
  return `In the rows of ${draft.target || '…'} where ${matches.join(' and ') || '…'}, ${written.join(', ') || '…'}.`;
}
