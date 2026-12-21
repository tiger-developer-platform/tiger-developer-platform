import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ScenarioStepResult } from './scenario.ts';
import { htmlReport, junitReport, reportFileName, type ReportRun } from './scenario-report.ts';

const step = (partial: Partial<ScenarioStepResult>): ScenarioStepResult => ({
  key: `${partial.iteration ?? 1}-${partial.position ?? 1}`,
  stepId: 's',
  position: 1,
  iteration: 1,
  kind: 'request',
  name: 'Log in',
  location: 'Shop',
  method: 'POST',
  url: 'http://x/login',
  status: 200,
  totalMs: 12,
  error: null,
  tests: [],
  extracts: [],
  logs: [],
  response: null,
  ...partial,
});

const run = (results: ScenarioStepResult[]): ReportRun => ({
  scenario: 'Checkout <flow>',
  startedAt: '2026-12-21T13:30:00.000Z',
  environment: 'Staging',
  summary: { steps: 3, failedSteps: 2, checks: 2, failedChecks: 1, stopped: false, totalMs: 1500 },
  results,
});

const results = [
  step({ tests: [{ id: 'a', label: 'status equals 200', passed: true, actual: '200', message: null }] }),
  step({ position: 2, name: 'Orders', tests: [{ id: 'b', label: '[0].total is less than 5', passed: false, actual: '9.5', message: null }], attempts: 3 }),
  step({ position: 3, name: 'Gone', error: 'connect ECONNREFUSED', status: null }),
  step({ position: 4, kind: 'delay', name: 'Wait 100 ms' }),
  step({ position: 5, kind: 'query', name: 'Check row', skipped: '{{orderId}} is set' }),
];

describe('junitReport', () => {
  it('writes a case per step with failures, errors and skips', () => {
    const report = junitReport(run(results));
    assert.match(report, /<testsuites name="Checkout &lt;flow&gt;" tests="4" failures="1" errors="1" skipped="1"/);
    assert.match(report, /<testcase classname="Checkout &lt;flow&gt;" name="2\. Orders \(try 3\)" time="0\.012">/);
    assert.match(report, /<failure message="1 of 1 checks failed" type="checks">\[0\]\.total is less than 5 — got 9\.5<\/failure>/);
    assert.match(report, /<error message="connect ECONNREFUSED" type="error">/);
    assert.match(report, /<skipped message="Runs when \{\{orderId\}\} is set"\/>/);
    assert.match(report, /<property name="environment" value="Staging"\/>/);
    assert.doesNotMatch(report, /Wait 100 ms/);
  });

  it('writes a suite per iteration with the data row', () => {
    const report = junitReport(run([step({ data: { id: '1' } }), step({ iteration: 2, data: { id: '2' } })]));
    assert.equal(report.match(/<testsuite /g)?.length, 2);
    assert.match(report, /name="Checkout &lt;flow&gt; · iteration 2 \(id=2\)"/);
    assert.match(report, /<property name="data.id" value="2"\/>/);
  });
});

describe('htmlReport', () => {
  it('escapes content and opens failed steps', () => {
    const page = htmlReport(run(results));
    assert.match(page, /<title>Checkout &lt;flow&gt; · test report<\/title>/);
    assert.match(page, /<span class="badge fail">Failed<\/span>/);
    assert.match(page, /<details open><summary><span class="icon bad">/);
    assert.doesNotMatch(page, /<script/);
  });

  it('names files after the scenario and time', () => {
    assert.match(reportFileName(run([]), 'xml'), /^Checkout flow \d{4}-\d{2}-\d{2} \d{4}\.xml$/);
  });
});
