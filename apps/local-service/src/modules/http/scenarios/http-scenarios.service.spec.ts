import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { StorageService } from '../../../core/storage/storage.service';
import { HttpScenariosService, KEPT_RUNS } from './http-scenarios.service';

describe('HttpScenariosService', () => {
  let directory: string;
  let storage: StorageService;
  let service: HttpScenariosService;
  const originalDataDir = process.env.TIGER_DATA_DIR;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-http-scenarios-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    service = new HttpScenariosService(storage);
  });

  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const run = (startedAt: string, failedSteps = 0) => ({
    startedAt,
    totalMs: 120,
    steps: 3,
    failedSteps,
    checks: 4,
    failedChecks: failedSteps,
    stopped: false,
    environmentName: 'Dev',
    results: [{ stepId: 'a', status: 200 }],
  });

  it('creates, updates, lists and deletes scenarios', () => {
    const first = service.create({ name: ' Checkout ', definition: { steps: [{ kind: 'delay', ms: 10 }] } });
    const second = service.create({ name: 'Login', definition: {} });
    expect(first.name).toBe('Checkout');
    expect(first.definition).toEqual({ steps: [{ kind: 'delay', ms: 10 }] });
    expect(first.lastRun).toBeNull();
    expect(service.list().map((item) => [item.name, item.position])).toEqual([
      ['Checkout', 0],
      ['Login', 1],
    ]);

    const updated = service.update(first.id, { name: 'Checkout flow', definition: { steps: [] } });
    expect(updated.name).toBe('Checkout flow');
    expect(updated.definition).toEqual({ steps: [] });

    service.delete(second.id);
    expect(service.list().map((item) => item.id)).toEqual([first.id]);
    expect(() => service.update(second.id, { name: 'x', definition: {} })).toThrow('Scenario not found.');
  });

  it('saves runs, reports the latest and keeps only the newest ones', () => {
    const scenario = service.create({ name: 'Checkout', definition: {} });
    for (let index = 0; index < KEPT_RUNS + 3; index += 1) {
      service.addRun(scenario.id, run(new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), index % 2));
    }
    const runs = service.runs(scenario.id);
    expect(runs).toHaveLength(KEPT_RUNS);
    expect(runs[0].startedAt).toBe(new Date(Date.UTC(2026, 0, 1, 0, KEPT_RUNS + 2)).toISOString());
    expect(runs[0]).not.toHaveProperty('results');

    const latest = service.get(scenario.id).lastRun;
    expect(latest).toMatchObject({ id: runs[0].id, steps: 3, failedSteps: 0, environmentName: 'Dev' });
    expect(service.run(scenario.id, runs[0].id).results).toEqual([{ stepId: 'a', status: 200 }]);

    service.clearRuns(scenario.id);
    expect(service.runs(scenario.id)).toEqual([]);
    expect(service.get(scenario.id).lastRun).toBeNull();
  });

  it('removes the runs with their scenario', () => {
    const scenario = service.create({ name: 'Checkout', definition: {} });
    const saved = service.addRun(scenario.id, run('2026-01-01T00:00:00.000Z'));
    service.delete(scenario.id);
    const left = storage.getDatabase().prepare('SELECT COUNT(*) AS count FROM http_scenario_runs').get() as { count: number };
    expect(left.count).toBe(0);
    expect(() => service.run(scenario.id, saved.id)).toThrow('Run not found.');
  });
});
