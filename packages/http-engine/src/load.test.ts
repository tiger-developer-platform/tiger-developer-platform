import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollection, HttpCollectionNode, HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { createLoadConfig, describeThreshold, peakUsers, profileSeconds, usersAt } from './load.ts';
import { bundleDependencies, createLoadBundle, loadBundleProblem } from './load-bundle.ts';
import { Histogram, LoadMetrics } from './load-metrics.ts';
import { LoadRunner } from './load-runner.ts';
import { createRequest } from './request.ts';
import { createDefinition, requestStep, type ScenarioStepResult } from './scenario.ts';
import { testRow } from './tests.ts';

const answer = (status: number): HttpSendResponse => ({
  status,
  statusText: '',
  url: '',
  headers: [],
  contentType: 'application/json',
  body: '{}',
  bodyEncoding: 'text',
  size: 2,
  truncated: false,
  headersMs: 1,
  totalMs: 20,
});

const collection: HttpCollection = {
  id: 'c1',
  name: 'Shop',
  variables: [{ name: 'base', value: 'http://shop', enabled: true, secret: false }],
  auth: { type: 'bearer', token: 'collection-token' },
  script: 'tdp.environment.set("fromScript", "yes");',
  position: 0,
  createdAt: '',
  updatedAt: '',
} as unknown as HttpCollection;

const node = (partial: Partial<HttpCollectionNode> & Pick<HttpCollectionNode, 'id' | 'kind' | 'name'>): HttpCollectionNode => ({
  collectionId: 'c1',
  parentId: null,
  request: null,
  auth: null,
  script: '',
  position: 0,
  updatedAt: '',
  ...partial,
});

const tree = {
  collections: [collection],
  nodes: [
    node({ id: 'api', kind: 'folder', name: 'API', auth: { type: 'basic', username: 'u', password: 'p' } }),
    node({
      id: 'users',
      kind: 'request',
      name: 'Get user',
      parentId: 'api',
      request: createRequest({ url: '{{base}}/users/{{id}}', auth: { type: 'inherit' } }) as unknown as Record<string, unknown>,
    }),
  ],
};

const definition = (data: string[] | null = null) =>
  createDefinition({
    steps: [requestStep('users', { tests: [testRow({ source: 'status', operator: 'equals', expected: '200' })] })],
    data: data ? { fileName: 'ids.csv', columns: ['id'], rows: data.map((id) => ({ id })) } : null,
  });

function runner(options: { status?: number; profile?: unknown; thresholds?: unknown[]; data?: string[] } = {}) {
  const sent: HttpSendRequest[] = [];
  const bundle = createLoadBundle(definition(options.data ?? null), tree, {});
  const load = new LoadRunner({
    config: createLoadConfig({
      profile: options.profile ?? { kind: 'constant', users: 3, seconds: 4 },
      thinkTime: { minMs: 0, maxMs: 0 },
      thresholds: options.thresholds ?? [],
    }),
    definition: definition(options.data ?? null),
    dependencies: {
      ...bundleDependencies(bundle, null, {
        send: async (request) => {
          sent.push(request);
          await new Promise((resolve) => setTimeout(resolve, 5));
          return answer(options.status ?? 200);
        },
      }),
      // No pre-request scripts in these runs (QuickJS is tested elsewhere).
      preRequest: undefined,
    },
    secondMs: 50,
    gracefulStopMs: 200,
  });
  return { load, sent };
}

describe('load config', () => {
  it('keeps numbers in range and fills defaults', () => {
    const config = createLoadConfig({ profile: { kind: 'constant', users: 99999, seconds: 0 }, thinkTime: { minMs: 900, maxMs: 100 }, thresholds: [{ metric: 'nope' }] });
    assert.deepEqual(config.profile, { kind: 'constant', users: 2000, seconds: 1 });
    assert.deepEqual(config.thinkTime, { minMs: 900, maxMs: 900 });
    assert.equal(config.thresholds[0].metric, 'p95');
    assert.equal(config.environment, 'none');
  });

  it('ramps users linearly through the stages', () => {
    const profile = createLoadConfig({ profile: { kind: 'ramping', startUsers: 0, stages: [{ seconds: 10, users: 100 }, { seconds: 20, users: 100 }, { seconds: 10, users: 0 }] } }).profile;
    assert.equal(profileSeconds(profile), 40);
    assert.equal(peakUsers(profile), 100);
    assert.equal(usersAt(profile, 0), 0);
    assert.equal(usersAt(profile, 5), 50);
    assert.equal(usersAt(profile, 15), 100);
    assert.equal(usersAt(profile, 35), 50);
    assert.equal(usersAt(profile, 40), 0);
  });

  it('describes thresholds', () => {
    const [threshold] = createLoadConfig({ thresholds: [{ metric: 'errorRate', stepId: 's1', operator: 'below', value: 1 }] }).thresholds;
    assert.equal(describeThreshold(threshold, () => 'Log in'), 'Failed requests of Log in below 1%');
  });
});

describe('load metrics', () => {
  it('estimates percentiles within about 2%', () => {
    const histogram = new Histogram();
    for (let ms = 1; ms <= 1000; ms += 1) histogram.add(ms);
    assert.ok(Math.abs(histogram.percentile(50) - 500) <= 10);
    assert.ok(Math.abs(histogram.percentile(95) - 950) <= 19);
    assert.equal(histogram.percentile(100), 1000);
    assert.equal(histogram.avg, 500.5);
  });

  it('counts error statuses as failed unless the step checks the status', () => {
    const metrics = new LoadMetrics(new Set(['checked']));
    const base = { key: 'k', position: 1, iteration: 1, kind: 'request' as const, name: 'x', location: '', method: 'GET' as const, url: '', totalMs: 5, error: null, tests: [], extracts: [], logs: [], response: null };
    metrics.record({ ...base, stepId: 'plain', status: 404 });
    metrics.record({ ...base, stepId: 'checked', status: 404 });
    assert.deepEqual(metrics.stepStats().map((step) => step.failed), [1, 0]);
  });

  it('counts steps, failed checks and errors without a time', () => {
    const metrics = new LoadMetrics();
    const result = (partial: Partial<ScenarioStepResult>): ScenarioStepResult => ({
      key: 'k',
      stepId: 's1',
      position: 1,
      iteration: 1,
      kind: 'request',
      name: 'Log in',
      location: 'Shop',
      method: 'POST',
      url: 'http://shop/login',
      status: 200,
      totalMs: 100,
      error: null,
      tests: [],
      extracts: [],
      logs: [],
      response: null,
      ...partial,
    });
    metrics.record(result({}));
    metrics.record(result({ status: 500, totalMs: 300, tests: [{ id: 't', label: 'status equals 200', passed: false, actual: '500', message: null }] }));
    metrics.record(result({ status: null, totalMs: null, error: 'connect ECONNREFUSED' }));
    metrics.record(result({ kind: 'delay', stepId: 'd' }));
    const [step] = metrics.stepStats();
    assert.equal(step.count, 3);
    assert.equal(step.failed, 2);
    assert.deepEqual(step.statuses, { 200: 1, 500: 1, error: 1 });
    assert.equal(step.max, 300);
    assert.deepEqual(
      metrics.issueList().map((issue) => issue.message),
      ['status equals 200 — got 500', 'connect ECONNREFUSED'],
    );
    const point = metrics.tick(1, 2);
    assert.equal(point.requests, 3);
    assert.equal(point.failed, 2);
    const [errors, slow] = metrics.evaluate(createLoadConfig({ thresholds: [{ metric: 'errorRate', value: 50 }, { metric: 'max', value: 1000 }] }).thresholds, 1);
    assert.equal(errors.actual, 66.7);
    assert.equal(errors.passed, false);
    assert.equal(slow.passed, true);
  });
});

describe('load bundle', () => {
  it('carries the inherited auth, its token owner and the scripts', () => {
    const bundle = createLoadBundle(definition(), tree, { env: '1' });
    assert.equal(bundle.requests.length, 1);
    const [request] = bundle.requests;
    assert.equal(request.location, 'Shop / API');
    assert.equal(request.inheritedOwner, 'node-api');
    assert.equal(request.inheritedAuth?.type, 'basic');
    assert.deepEqual(request.scripts.map((script) => script.source), ['Collection "Shop"']);
    assert.deepEqual(bundle.collectionVariables, { c1: { base: 'http://shop' } });
    assert.equal(loadBundleProblem(bundle), null);

    const deps = bundleDependencies(bundle, null, { send: async () => answer(200) });
    const item = deps.resolve('users')!;
    const sent = deps.prepare(item, { base: 'http://shop', id: '7' }) as HttpSendRequest;
    assert.equal(sent.url, 'http://shop/users/7');
    assert.ok(sent.headers.some((header) => header.name === 'Authorization' && header.value.startsWith('Basic ')));
  });
});

describe('load runner', () => {
  it('runs the users for the profile and closes a point per second', async () => {
    const { load, sent } = runner({ data: ['1', '2'] });
    const result = await load.run();
    assert.equal(result.outcome, 'completed');
    assert.equal(load.peakUsers, 3);
    assert.ok(load.metrics.points.length >= 4);
    assert.equal(load.metrics.points[0].users, 3);
    const totals = load.metrics.totals();
    assert.ok(totals.count >= 6, `sent ${totals.count}`);
    assert.equal(totals.failed, 0);
    assert.ok(load.metrics.iterations >= 6);
    // Data rows go round between the users' iterations.
    assert.deepEqual(new Set(sent.map((request) => request.url)), new Set(['http://shop/users/1', 'http://shop/users/2']));
  });

  it('stops on a threshold that aborts', async () => {
    const { load } = runner({ status: 500, profile: { kind: 'constant', users: 2, seconds: 40 }, thresholds: [{ metric: 'errorRate', operator: 'below', value: 1, abort: true }] });
    const result = await load.run();
    assert.equal(result.outcome, 'aborted');
    assert.equal(result.abortedBy, 'Failed requests below 1%');
    assert.equal(result.thresholds[0].passed, false);
    assert.ok(load.metrics.points.length <= 3);
  });

  it('follows a ramp and can be stopped', async () => {
    const { load } = runner({ profile: { kind: 'ramping', startUsers: 0, stages: [{ seconds: 4, users: 4 }, { seconds: 40, users: 4 }] } });
    const done = load.run();
    await new Promise((resolve) => setTimeout(resolve, 400));
    load.stop();
    const result = await done;
    assert.equal(result.outcome, 'stopped');
    assert.equal(load.peakUsers, 4);
    const users = load.metrics.points.map((point) => point.users);
    assert.ok(users[0] <= 2, `ramp starts low: ${users.join(',')}`);
  });
});
