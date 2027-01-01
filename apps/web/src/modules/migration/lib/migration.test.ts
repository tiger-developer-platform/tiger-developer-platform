import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MigrationColumn, MigrationRule, MigrationTable, MigrationTablePlan, MigrationTableProgress } from '@tiger-developer-platform/contracts';

import { bytesText, sideSpeed, DEFAULT_MIGRATION_OPTIONS, destroys, durationText, expressionPresets, fromColumn, isFlagType, isNumberType, lookupText, mappingProblem, missingColumns, originOf, remainingMs, ruleProblem, ruleText, runFraction, startProblem, unusedColumns, withChoices } from './migration.ts';

const column = (source: string | null, more: Partial<MigrationColumn> = {}): MigrationColumn => ({ source, expression: null, sourceType: 'INT', target: (source ?? 'x').toLowerCase(), targetType: 'integer', nullable: true, key: false, include: true, ...more });
const plan = (more: Partial<MigrationTablePlan> = {}, table: Partial<MigrationTable> = {}): MigrationTablePlan => ({
  table: { id: '1', source: 'CUST', query: null, where: '', target: 'cust', action: 'append', columns: [column('ID'), column('NAME')], ddl: null, after: [], ...table },
  exists: false, ddl: '', targetColumns: [], sourceColumns: [], estimatedRows: null, method: 'ranges', warnings: [], error: null, ...more,
});
const progress = (more: Partial<MigrationTableProgress>): MigrationTableProgress => ({ id: '1', source: '', target: '', status: 'copying', method: 'ranges', created: false, read: 0, written: 0, skipped: 0, rejected: 0, estimatedRows: null, fraction: null, error: null, errors: [], warnings: [], sourceCount: null, targetCount: null, resumable: true, startedAt: null, finishedAt: null, ...more });

describe('migration', () => {
  it('weighs tables by their rows', () => {
    assert.equal(runFraction([progress({ status: 'done', read: 100 }), progress({ fraction: 0.5, estimatedRows: 300 })]), 0.625);
    assert.equal(runFraction([progress({})]), null);
    assert.equal(remainingMs({ progress: [progress({ fraction: 0.25 })], activeMs: 10_000, status: 'running' }), 30_000);
    assert.equal(remainingMs({ progress: [progress({ fraction: 0.25 }), progress({ status: 'waiting' })], activeMs: 10_000, status: 'running' }), null);
    assert.equal(durationText(3_725_000), '1 h 2 min');
  });

  it('writes sizes', () => {
    assert.deepEqual([0, 999, 1500, 99_960, 999_600, 12_345_678, 5e12].map(bytesText), ['0 B', '999 B', '1.5 KB', '100 KB', '1.0 MB', '12.3 MB', '5.0 TB']);
  });

  it('tells the speed of each side', () => {
    const stats = { peakSource: 4, peakTarget: 4, batches: 10, rowsRead: 50_000, rowsWritten: 40_000, bytes: 5_000_000, readMs: 200, writeMs: 4000, retries: 0 };
    const side = { open: 4, limit: null, others: 6 };
    const activity = { parallel: 4, slower: null, parts: null, step: null, connections: [], source: { ...side, busy: 0.25, rowsPerSecond: 2000 }, target: { ...side, busy: 0.95, rowsPerSecond: 1900 } };
    assert.deepEqual(sideSpeed({ activity, activeMs: 20_000 }, stats, 'source'), { now: 2000, possible: 8000, average: 2500, bytesPerSecond: 200_000, batchMs: 20 });
    assert.deepEqual(sideSpeed({ activity, activeMs: 20_000 }, stats, 'target'), { now: 1900, possible: null, average: 2000, bytesPerSecond: 190_000, batchMs: 400 });
    assert.deepEqual(sideSpeed({ activity: null, activeMs: 20_000 }, stats, 'target'), { now: null, possible: null, average: 2000, bytesPerSecond: 200_000, batchMs: 400 });
  });

  it('tells why it cannot start', () => {
    const problem = (plans: MigrationTablePlan[], options = {}) => startProblem(plans, { ...DEFAULT_MIGRATION_OPTIONS, ...options }) ?? '';
    assert.match(problem([]), /Select tables/);
    assert.equal(problem([plan()]), '');
    assert.match(problem([plan(), plan()]), /two tables/);
    assert.match(problem([plan()], { writeMode: 'skip' }), /key/);
    assert.match(problem([plan({}, { columns: [column(null)] })]), /where its value/);
  });

  it('names what is destroyed', () => {
    assert.deepEqual(destroys([plan({}, { action: 'recreate' }), plan({ exists: true }), plan({ exists: true }, { action: 'empty' })]), ['cust: all rows are deleted']);
  });

  const sources = (...names: string[]) => names.map((name) => ({ name, dataType: 'INT' }));
  const shape = ({ table }: MigrationTablePlan) => table.columns.map((item) => [item.target, item.source, item.targetType, originOf(item)]);
  const there = (name: string, more = {}) => ({ name, dataType: 'integer', nullable: true, hasDefault: false, key: false, generated: false, ...more });
  const rule: MigrationRule = { cases: [{ match: 'any', conditions: [{ column: 'ID', columnType: 'INT', operator: 'eq', value: '1', to: '' }, { column: 'NAME', columnType: 'INT', operator: 'empty', value: '', to: '' }], value: { kind: 'value', value: 'true', columnType: '' } }], otherwise: { kind: 'column', value: 'NAME', columnType: 'INT' } };

  it('puts earlier choices on a table that is created', () => {
    const earlier = plan({}, { where: 'ID > 5', ddl: 'CREATE …', after: ['CREATE INDEX …'], columns: [column('ID', { targetType: 'bigint' }), column('GONE'), column(null, { fixed: '1', target: 'one' })] }).table;
    const fresh = plan({ sourceColumns: sources('ID', 'NAME') });
    const again = withChoices(fresh, earlier);
    assert.equal(again.table.where, 'ID > 5');
    assert.equal(again.table.ddl, 'CREATE …');
    assert.deepEqual(shape(again), [['id', 'ID', 'bigint', 'column'], ['one', null, 'integer', 'fixed'], ['name', 'NAME', 'integer', 'column']]);
    // For another database its own types are taken, and statements that name the old place are not.
    const other = withChoices(fresh, earlier, { sameType: false });
    assert.equal(shape(other)[0][2], 'integer');
    assert.deepEqual([other.table.ddl, other.table.after], [null, []]);
  });

  it('puts an earlier mapping on a table that exists', () => {
    const planned = plan({ exists: true, sourceColumns: sources('ID', 'NAME', 'A'), targetColumns: [there('id'), there('a'), there('v'), there('name')] }, { columns: [column('ID'), column('A', { target: 'a' }), column(null, { target: 'v', include: false }), column('NAME')] });
    const earlier = plan({}, { action: 'recreate', columns: [column('A', { target: 'V' }), column(null, { target: 'name', rule }), column('GONE', { target: 'id' })] }).table;
    const again = withChoices(planned, earlier);
    // A goes to v, so it is not matched with a any more; the source of id is gone.
    assert.deepEqual(shape(again).map(([target, source, , kind]) => [target, source, kind]), [['id', null, 'none'], ['a', null, 'none'], ['v', 'A', 'column'], ['name', null, 'rule']]);
    assert.equal(again.table.action, 'append');
    assert.deepEqual(again.lost, ['id']);
  });

  it('matches the same names when another table is chosen', () => {
    const planned = plan({ exists: true, sourceColumns: sources('ID', 'NAME', 'A'), targetColumns: [there('id'), there('a'), there('v'), there('name')] }, { columns: [column('ID'), column('A'), column(null, { target: 'v', include: false }), column('NAME')] });
    const earlier = plan({}, { columns: [column('A', { target: 'V' }), column('ID', { target: 'name' }), column(null, { target: 'a', include: false }), column('NAME', { target: 'other' }), column(null, { target: 'fix', fixed: '1' }), column(null, { target: 'id', rule })] }).table;
    const again = withChoices(planned, earlier, { otherTable: true });
    assert.deepEqual(shape(again).map(([target, source, , kind]) => [target, source, kind]), [['id', null, 'rule'], ['a', 'A', 'column'], ['v', 'A', 'column'], ['name', 'NAME', 'column']]);
    assert.deepEqual(again.lost, ['fix']);
  });

  it('shows what is missing and what is left out', () => {
    const mapped = plan({ exists: true, sourceColumns: sources('ID', 'NAME', 'REST'), targetColumns: [there('id'), there('must', { nullable: false }), there('auto', { nullable: false, hasDefault: true })] }, { columns: [column(null, { target: 'id', rule }), column(null, { target: 'must', include: false }), column(null, { target: 'auto', include: false })] });
    assert.deepEqual(missingColumns(mapped), ['must']);
    assert.deepEqual(unusedColumns(mapped), ['REST']);
    assert.equal(mappingProblem(mapped.table), null);
    assert.match(mappingProblem({ ...mapped.table, columns: [column(null, { target: 'x', expression: ' ' })] }) ?? '', /SQL expression/);
    assert.match(mappingProblem({ ...mapped.table, columns: [column('ID', { target: 'x' }), column('NAME', { target: 'x' })] }) ?? '', /two columns/);
  });

  it('leaves the numbering to the database or a sequence', () => {
    const numbered = plan({ exists: true, sourceColumns: sources('ID'), targetColumns: [{ ...there('no', { nullable: false }), hasDefault: true, numbered: true }] }, { columns: [column(null, { target: 'no', include: false })] });
    assert.deepEqual(missingColumns(numbered), []);
    const sequence = column(null, { target: 'no', sequence: 'no_seq' });
    assert.equal(originOf(sequence), 'sequence');
    assert.equal(mappingProblem({ ...numbered.table, columns: [sequence] }), null);
    assert.equal(withChoices(numbered, { ...numbered.table, columns: [sequence] }).table.columns[0].sequence, 'no_seq');
    // Not for another table: that one has its own numbers.
    assert.equal(originOf(withChoices(numbered, { ...numbered.table, columns: [sequence] }, { otherTable: true }).table.columns[0]), 'none');
    assert.equal(originOf(fromColumn(sequence, { name: 'ID', dataType: 'INT' })), 'column');
    assert.ok(['bigint', 'NUMBER(10,0)', 'DECIMAL(9,0)'].every(isNumberType));
    assert.ok(!isNumberType('character varying(20)'));
  });

  it('finds values in another table of the target', () => {
    const lookup = { table: 'PARENT', match: 'REF', value: 'ID', column: 'KRFN', columnType: 'DECIMAL(9,0)', missing: 'reject' as const };
    const filled = column(null, { target: 'PARENT_ID', lookup });
    const planned = plan({ exists: true, sourceColumns: [{ name: 'KRFN', dataType: 'CHAR(9)' }, ...sources('REST')], targetColumns: [there('PARENT_ID', { nullable: false })] }, { columns: [column(null, { target: 'PARENT_ID', include: false })] });
    assert.equal(originOf(filled), 'lookup');
    assert.equal(lookupText(lookup), 'PARENT.ID where REF is KRFN');
    assert.equal(mappingProblem({ ...planned.table, columns: [filled] }), null);
    assert.match(mappingProblem({ ...planned.table, columns: [{ ...filled, lookup: { ...lookup, match: '' } }] }) ?? '', /compare/);
    const again = withChoices(planned, { ...planned.table, columns: [filled] });
    // With the type the source has today.
    assert.equal(again.table.columns[0].lookup?.columnType, 'CHAR(9)');
    assert.deepEqual([missingColumns(again), unusedColumns(again)], [[], ['REST']]);
    assert.equal(originOf(fromColumn(filled, { name: 'KRFN', dataType: 'INT' })), 'column');
    assert.deepEqual(withChoices({ ...planned, sourceColumns: sources('REST') }, { ...planned.table, columns: [filled] }).lost, ['PARENT_ID']);
  });

  it('describes rules', () => {
    assert.equal(ruleText(rule), 'if ID is 1 or NAME is empty → "true"; otherwise NAME');
    assert.equal(ruleProblem(rule), null);
    assert.match(ruleProblem({ ...rule, cases: [{ ...rule.cases[0], conditions: [{ ...rule.cases[0].conditions[0], operator: 'between' }] }] }) ?? '', /upper limit/);
    assert.ok(['NUMBER(1,0)', 'boolean', 'CHAR(1)', 'bit', 'TINYINT(1)'].every(isFlagType));
    assert.ok(!['NUMBER(10,0)', 'CHAR(10)', 'bigint'].some(isFlagType));
  });

  it('offers conversions that fit the column', () => {
    const labels = (type: string) => expressionPresets('db2i', { sourceType: type }, 'T."X"').map((preset) => preset.label);
    assert.ok(labels('DECIMAL(8,0)').includes('Date from CYYMMDD'));
    assert.ok(labels('CHAR(10)').includes('Trim spaces'));
    assert.ok(!labels('CHAR(10)').includes('Date from YYYYMMDD'));
  });
});
