import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LoadPoint, LoadRunDetail } from '@tiger-developer-platform/contracts';

import { loadRunAttachment, summarizedTimeline } from './aiReport.ts';

const stats = { count: 200, failed: 5, avg: 120.4, min: 8, max: 900, p50: 100, p90: 300, p95: 412, p99: 800 };
const point = (second: number, requests: number, avg: number): LoadPoint => ({ second, users: second, requests, failed: 1, avg, p50: avg, p95: avg * 2, p99: avg * 3 });
const run = {
  id: 'run-1',
  planId: 'plan-1',
  status: 'failed',
  scenarioName: 'Checkout',
  environmentName: 'staging',
  durationMs: 60_000,
  peakUsers: 20,
  iterations: 50,
  checks: 200,
  failedChecks: 2,
  rps: 3.333,
  totals: stats,
  thresholds: [{ id: 't', label: 'p95 of all requests below 300 ms', actual: 412.2, passed: false }],
  error: null,
  config: { profile: { kind: 'ramping', startUsers: 1, stages: [{ seconds: 30, users: 20 }, { seconds: 30, users: 0 }] }, thinkTime: { minMs: 100, maxMs: 200 }, thresholds: [], environment: 'none' },
  steps: [{ ...stats, stepId: 's', name: 'Pay', location: 'Shop', kind: 'request', checks: 0, failedChecks: 0, statuses: { 200: 195, 500: 5 } }],
  points: [point(1, 10, 100), point(2, 30, 200)],
  issues: [{ stepName: 'Pay', message: '{"password":"hunter22"} https://me:pass123@a.example Bearer abcdefghijkl', count: 5 }],
} as unknown as LoadRunDetail;

test('a run is written as figures, without the secrets in its messages', () => {
  const { kind, title, text } = loadRunAttachment(run);
  assert.deepEqual([kind, title], ['load', 'Checkout load test']);
  for (const part of ['from 1 users, to 20 in 30 s, then to 0 in 30 s', '200, 3.33/s, 5 failed (2.5%)', 'p95 412 ms', 'FAILED: p95 of all requests below 300 ms (got 412.2)', 'Pay | HTTP request | 200', '200 x195, 500 x5', 'x5 Pay:']) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /hunter22|pass123|abcdefghijkl/);
});

test('a long timeline is averaged by requests', () => {
  assert.deepEqual(summarizedTimeline([point(1, 10, 100), point(2, 30, 200)], 1), ['1-2 s | 2 | 20/s | 2 | 175 ms | 350 ms']);
  assert.equal(summarizedTimeline(Array.from({ length: 3600 }, (_, index) => point(index, 1, 1))).length, 40);
  assert.deepEqual(summarizedTimeline([point(5, 0, 0)]), ['5 s | 5 | 0/s | 1 | - | -']);
});
