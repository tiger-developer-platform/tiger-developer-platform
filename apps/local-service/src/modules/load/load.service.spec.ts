import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HttpSendResponse, LoadRunDetail } from '@tiger-developer-platform/contracts';

import { StorageService } from '../../core/storage/storage.service';
import { KEPT_RUNS, LoadPlansService } from './load-plans.service';
import { LoadRunsService } from './load-runs.service';

describe('Load tests', () => {
  let directory: string;
  let storage: StorageService;
  let plans: LoadPlansService;
  const originalDataDir = process.env.TIGER_DATA_DIR;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-load-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    plans = new LoadPlansService(storage);
  });

  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const detail = (planId: string, startedAt: string): LoadRunDetail => ({
    id: `00000000-0000-4000-8000-${startedAt.slice(-12).replace(/\D/g, '0').padStart(12, '0')}`,
    planId,
    status: 'passed',
    startedAt,
    durationMs: 1000,
    scenarioName: 'Checkout',
    environmentName: null,
    peakUsers: 5,
    iterations: 10,
    checks: 10,
    failedChecks: 0,
    rps: 10,
    totals: { count: 10, failed: 0, avg: 5, min: 1, max: 9, p50: 5, p90: 8, p95: 9, p99: 9 },
    thresholds: [],
    error: null,
    config: { profile: { kind: 'constant', users: 5, seconds: 1 }, thinkTime: { minMs: 0, maxMs: 0 }, thresholds: [], environment: 'none' },
    steps: [],
    points: [{ second: 1, users: 5, requests: 10, failed: 0, avg: 5, p50: 5, p95: 9, p99: 9 }],
    issues: [],
  });

  it('saves plans and their runs, keeping the latest ones', () => {
    const plan = plans.create({ name: ' Checkout load ', scenarioId: null, config: { a: 1 } });
    expect(plan.name).toBe('Checkout load');
    expect(plans.update(plan.id, { name: 'Renamed', scenarioId: null, config: { b: 2 } }).config).toEqual({ b: 2 });

    for (let index = 0; index < KEPT_RUNS + 2; index += 1) {
      plans.saveRun(detail(plan.id, `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`));
    }
    const runs = plans.runs(plan.id);
    expect(runs).toHaveLength(KEPT_RUNS);
    expect(runs[0]).not.toHaveProperty('points');
    expect(plans.get(plan.id).lastRun?.startedAt).toBe(runs[0].startedAt);
    expect(plans.run(runs[0].id).points).toHaveLength(1);

    plans.delete(plan.id);
    expect(plans.list()).toEqual([]);
    // A run that ends after its plan was deleted is dropped.
    expect(() => plans.saveRun(detail(plan.id, '2026-01-02T00:00:00.000Z'))).not.toThrow();
  });

  it('runs a scenario against a server and saves the run', async () => {
    let hits = 0;
    const server = http.createServer((request, response) => {
      hits += 1;
      response.writeHead(request.url === '/fail' ? 500 : 200, { 'content-type': 'application/json', connection: 'close' });
      response.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = {
      send: async (request: { url: string; method: string }): Promise<HttpSendResponse> => {
        const started = Date.now();
        const response = await fetch(request.url, { method: request.method });
        const body = await response.text();
        return {
          status: response.status,
          statusText: response.statusText,
          url: request.url,
          headers: [],
          contentType: 'application/json',
          body,
          bodyEncoding: 'text',
          size: body.length,
          truncated: false,
          headersMs: 1,
          totalMs: Date.now() - started,
        };
      },
    };
    const runs = new LoadRunsService(plans, client as never, {} as never, {} as never, {} as never);
    const plan = plans.create({ name: 'Smoke', scenarioId: null, config: {} });
    const request = (id: string, url: string) => ({
      node: { id, collectionId: 'c1', parentId: null, kind: 'request', name: id, request: { method: 'GET', url }, auth: null, script: '', position: 0, updatedAt: '' },
      collectionId: 'c1',
      location: 'Shop',
      folder: '',
      inheritedAuth: null,
      inheritedOwner: 'col-c1',
      scripts: [],
    });
    try {
      const started = await runs.start({
        planId: plan.id,
        config: {
          profile: { kind: 'constant', users: 2, seconds: 1 },
          thinkTime: { minMs: 0, maxMs: 10 },
          thresholds: [{ metric: 'errorRate', operator: 'below', value: 1 }],
        },
        scenarioName: 'Smoke',
        environmentName: null,
        bundle: {
          definition: {
            steps: [
              { id: 'a', kind: 'request', nodeId: 'ok', tests: [{ source: 'status', operator: 'equals', expected: '200' }] },
              { id: 'b', kind: 'request', nodeId: 'fail' },
            ],
          },
          requests: [request('ok', `${base}/ok`), request('fail', '{{base}}/fail')],
          collectionVariables: { c1: { base } },
          environmentVariables: {},
        },
      });
      expect(started.status).toBe('running');
      expect(runs.isRunning(plan.id)).toBe(true);
      await expect(runs.start({ planId: plan.id, config: {}, scenarioName: 'x', environmentName: null, bundle: started as never })).rejects.toThrow(
        'already running',
      );

      while (runs.isRunning(plan.id)) await new Promise((resolve) => setTimeout(resolve, 50));
      const [saved] = plans.runs(plan.id);
      const run = runs.get(saved.id);
      expect(run.status).toBe('failed');
      expect(run.peakUsers).toBe(2);
      expect(run.totals.count).toBeGreaterThan(2);
      expect(run.steps.map((step) => step.name)).toEqual(['ok', 'fail']);
      expect(run.steps[1].statuses).toEqual({ 500: run.steps[1].count });
      expect(run.thresholds[0].passed).toBe(false);
      expect(hits).toBe(run.totals.count);

      // Each request is kept with what was sent and received.
      const page = plans.samples(run.id, { limit: 2 });
      expect(page.items).toHaveLength(2);
      expect(page.kept).toBe(run.totals.count);
      const failed = plans.samples(run.id, { failed: true, stepId: 'b' });
      expect(failed.matched).toBe(run.steps[1].count);
      expect(failed.items.every((item) => item.status === 500 && item.failed)).toBe(true);
      const sample = plans.sample(run.id, failed.items[0].number);
      expect(sample.result).toMatchObject({ url: `${base}/fail`, request: { body: null }, response: { status: 500, body: '{"ok":true}' } });
      plans.deleteRun(plan.id, run.id);
      expect(storage.getDatabase().prepare('SELECT COUNT(*) AS count FROM load_run_samples').get()).toEqual({ count: 0 });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
