import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MigrationColumn, MigrationTable, MigrationTablePlan, MigrationTableProgress } from '@tiger-developer-platform/contracts';

import { DEFAULT_MIGRATION_OPTIONS, destroys, durationText, expressionPresets, remainingMs, runFraction, startProblem, withChoices } from './migration.ts';

const column = (source: string | null, more: Partial<MigrationColumn> = {}): MigrationColumn => ({ source, expression: null, sourceType: 'INT', target: (source ?? 'x').toLowerCase(), targetType: 'integer', nullable: true, key: false, include: true, ...more });
const plan = (more: Partial<MigrationTablePlan> = {}, table: Partial<MigrationTable> = {}): MigrationTablePlan => ({
  table: { id: '1', source: 'CUST', query: null, where: '', target: 'cust', action: 'append', columns: [column('ID'), column('NAME')], ddl: null, after: [], ...table },
  exists: false, ddl: '', targetColumns: [], estimatedRows: null, method: 'ranges', warnings: [], error: null, ...more,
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

  it('tells why it cannot start', () => {
    const problem = (plans: MigrationTablePlan[], options = {}) => startProblem(plans, { ...DEFAULT_MIGRATION_OPTIONS, ...options }) ?? '';
    assert.match(problem([]), /Select tables/);
    assert.equal(problem([plan()]), '');
    assert.match(problem([plan(), plan()]), /two tables/);
    assert.match(problem([plan()], { writeMode: 'skip' }), /key/);
    assert.match(problem([plan({}, { columns: [column(null)] })]), /source/);
  });

  it('names what is destroyed', () => {
    assert.deepEqual(destroys([plan({}, { action: 'recreate' }), plan({ exists: true }), plan({ exists: true }, { action: 'empty' })]), ['cust: all rows are deleted']);
  });

  it('puts earlier choices on a new plan', () => {
    const shape = ({ table }: MigrationTablePlan) => table.columns.map(({ target, targetType, include }) => [target, targetType, include]);
    const earlier = plan({}, { where: 'ID > 5', ddl: 'CREATE …', columns: [column('ID', { targetType: 'bigint' }), column('NAME', { include: false }), column('GONE'), column(null, { expression: '1', target: 'one' })] }).table;
    const again = withChoices(plan(), earlier);
    assert.equal(again.table.where, 'ID > 5');
    assert.deepEqual(shape(again), [['id', 'bigint', true], ['name', 'integer', false], ['one', 'integer', true]]);
    const existing = withChoices(plan({ exists: true, targetColumns: [{ name: 'id', dataType: 'integer', nullable: false, hasDefault: false, key: true }] }), earlier);
    assert.deepEqual(shape(existing), [['id', 'integer', true], ['name', 'integer', false]]);
  });

  it('offers conversions that fit the column', () => {
    const labels = (type: string) => expressionPresets('db2i', { sourceType: type }, 'T."X"').map((preset) => preset.label);
    assert.ok(labels('DECIMAL(8,0)').includes('Date from CYYMMDD'));
    assert.ok(labels('CHAR(10)').includes('Trim spaces'));
    assert.ok(!labels('CHAR(10)').includes('Date from YYYYMMDD'));
  });
});
