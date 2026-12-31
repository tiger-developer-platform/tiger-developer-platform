import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { MigrationRunSummary } from '@tiger-developer-platform/contracts';

import { filterRuns, speedOf, totalsOf } from './history.ts';

const run = (id: string, more: Partial<MigrationRunSummary> = {}): MigrationRunSummary => ({ id, name: id, kind: 'insert', status: 'done', sourceName: 'AS400 · LIB', targetName: 'TCID · OAKINCI', tables: 1, rows: 1000, startedAt: '', finishedAt: '', activeMs: 2000, rejected: 0, problem: null, imported: false, ...more });
const runs = [run('customers'), run('policy ids', { kind: 'update' }), run('orders', { rejected: 3 }), run('stocks', { status: 'failed', problem: 'ORA-02391: limit' }), run('now', { status: 'running' })];
const names = (filter: Partial<Parameters<typeof filterRuns>[1]>) => filterRuns(runs, { text: '', kind: 'all', status: 'all', ...filter }).map(({ id }) => id);

describe('migration history', () => {
  it('filters runs', () => {
    assert.equal(names({}).length, 5);
    assert.deepEqual(names({ kind: 'update' }), ['policy ids']);
    assert.deepEqual(names({ status: 'problem' }), ['orders', 'stocks']);
    assert.deepEqual(names({ status: 'running' }), ['now']);
    assert.deepEqual(names({ text: 'oakinci ora-02391' }), ['stocks']);
  });

  it('sums up runs', () => {
    assert.equal(speedOf(runs[0]), 500);
    assert.equal(speedOf({ rows: 10, activeMs: 3 }), null);
    assert.deepEqual(totalsOf(runs.slice(0, 3)), { rows: 3000, activeMs: 6000, rejected: 3 });
  });
});
