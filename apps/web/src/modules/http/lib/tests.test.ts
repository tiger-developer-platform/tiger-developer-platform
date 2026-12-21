import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpSendResponse } from '@tiger-developer-platform/contracts';

import { readPostmanEvents, toPostmanTestScript } from './postman-tests.ts';
import { createRequest } from '@tiger-developer-platform/http-engine/request';
import { createTests, extractRow, extractValues, parseJsonPath, readJsonPath, runTests, setVariables, testRow } from '@tiger-developer-platform/http-engine/tests';

const response = (partial: Partial<HttpSendResponse> = {}): HttpSendResponse => ({
  status: 201,
  statusText: 'Created',
  url: 'https://api.test/orders',
  headers: [
    { name: 'content-type', value: 'application/json; charset=utf-8' },
    { name: 'set-cookie', value: 'a=1' },
    { name: 'set-cookie', value: 'b=2' },
  ],
  contentType: 'application/json',
  body: JSON.stringify({ data: { id: 42, token: 'abc.def', tags: ['new', 'paid'], 'a b': true, empty: null }, items: [{ id: 1 }, { id: 2 }] }),
  bodyEncoding: 'text',
  size: 100,
  truncated: false,
  headersMs: 10,
  totalMs: 120,
  ...partial,
});

describe('JSON paths', () => {
  it('reads nested values, indexes and lengths', () => {
    assert.deepEqual(parseJsonPath('$.data.items[0].id'), ['data', 'items', 0, 'id']);
    assert.deepEqual(parseJsonPath("data['a b']"), ['data', 'a b']);
    const data = JSON.parse(response().body);
    assert.deepEqual(readJsonPath(data, 'data.id'), { found: true, value: 42 });
    assert.deepEqual(readJsonPath(data, 'items[-1].id'), { found: true, value: 2 });
    assert.deepEqual(readJsonPath(data, 'items.1.id'), { found: true, value: 2 });
    assert.deepEqual(readJsonPath(data, 'items.length'), { found: true, value: 2 });
    assert.deepEqual(readJsonPath(data, 'data.token.length'), { found: true, value: 7 });
    assert.deepEqual(readJsonPath(data, "$['data']['a b']"), { found: true, value: true });
    assert.equal(readJsonPath(data, 'data.missing').found, false);
    assert.equal(readJsonPath(data, 'items[5]').found, false);
    assert.throws(() => parseJsonPath('data..id]'), /not a JSON path/);
  });
});

describe('checks', () => {
  it('compares status, time, headers, JSON values and body text', () => {
    const rows = [
      testRow({ source: 'status', operator: 'equals', expected: '201' }),
      testRow({ source: 'status', operator: 'lessThan', expected: '300' }),
      testRow({ source: 'time', operator: 'lessThan', expected: '100' }),
      testRow({ source: 'header', path: 'Content-Type', operator: 'contains', expected: 'json' }),
      testRow({ source: 'header', path: 'set-cookie', operator: 'equals', expected: 'a=1, b=2' }),
      testRow({ source: 'json', path: 'data.id', operator: 'equals', expected: '{{id}}' }),
      testRow({ source: 'json', path: 'data.tags', operator: 'contains', expected: 'paid' }),
      testRow({ source: 'json', path: 'data.token', operator: 'matches', expected: '^abc\\.' }),
      testRow({ source: 'json', path: 'data.empty', operator: 'notExists' }),
      testRow({ source: 'json', path: 'data.missing', operator: 'equals', expected: '1' }),
      testRow({ source: 'body', operator: 'notContains', expected: 'error' }),
      testRow({ source: 'json', path: 'data.id', operator: 'greaterThan', expected: 'many' }),
      testRow({ source: 'status', enabled: false }),
    ];
    const results = runTests(rows, response(), (text) => text.replace('{{id}}', '42'));
    assert.deepEqual(
      results.map((result) => [result.label, result.passed]),
      [
        ['status equals 201', true],
        ['status is less than 300', true],
        ['time (ms) is less than 100', false],
        ['header Content-Type contains json', true],
        ['header set-cookie equals a=1, b=2', true],
        ['data.id equals 42', true],
        ['data.tags contains paid', true],
        ['data.token matches regex ^abc\\.', true],
        ['data.empty does not exist', true],
        ['data.missing equals 1', false],
        ['body text does not contain error', true],
        ['data.id is greater than many', false],
      ],
    );
    assert.equal(results[2].actual, '120');
    assert.equal(results[9].message, 'Not found in the response.');
    assert.equal(results[11].message, 'Both values must be numbers.');
  });

  it('reports bodies that are not JSON', () => {
    const [result] = runTests([testRow({ source: 'json', path: 'id', operator: 'exists' })], response({ body: '<html>' }));
    assert.deepEqual([result.passed, result.message], [false, 'The body is not JSON.']);
  });

  it('is kept with the request and repaired when read', () => {
    const request = createRequest({ tests: [{ source: 'nope', operator: 'equals', expected: 1 }, 'junk'], extracts: [{ variable: 'token', scope: 'collection' }] });
    assert.equal(request.tests.length, 1);
    assert.deepEqual([request.tests[0].source, request.tests[0].expected], ['status', '']);
    assert.deepEqual([request.extracts[0].variable, request.extracts[0].source, request.extracts[0].scope], ['token', 'json', 'collection']);
    assert.deepEqual(createTests(null), []);
  });
});

describe('extraction', () => {
  it('reads values into variables', () => {
    const results = extractValues(
      [
        extractRow({ variable: 'token', path: 'data.token' }),
        extractRow({ variable: 'ids', path: 'items', scope: 'collection' }),
        extractRow({ variable: 'type', source: 'header', path: 'content-type' }),
        extractRow({ variable: 'gone', path: 'data.nothing' }),
        extractRow({ variable: ' ', path: 'data.id' }),
      ],
      response(),
    );
    assert.deepEqual(
      results.map((result) => [result.variable, result.scope, result.value]),
      [
        ['token', 'environment', 'abc.def'],
        ['ids', 'collection', '[{"id":1},{"id":2}]'],
        ['type', 'environment', 'application/json; charset=utf-8'],
        ['gone', 'environment', null],
      ],
    );
  });

  it('updates existing variables in place and adds new ones', () => {
    const next = setVariables(
      [
        { id: 'a', name: 'token', value: 'old', enabled: false, secret: true },
        { id: 'b', name: 'base', value: 'https://x', enabled: true, secret: false },
      ],
      { token: 'new', id: '42' },
    );
    assert.deepEqual(next.slice(0, 2), [
      { id: 'a', name: 'token', value: 'new', enabled: true, secret: true },
      { id: 'b', name: 'base', value: 'https://x', enabled: true, secret: false },
    ]);
    assert.deepEqual({ ...next[2], id: '' }, { id: '', name: 'id', value: '42', enabled: true, secret: false });
  });
});

describe('Postman test scripts', () => {
  const rows = [
    testRow({ source: 'status', operator: 'equals', expected: '201' }),
    testRow({ source: 'json', path: 'data.tags', operator: 'contains', expected: 'paid' }),
    testRow({ source: 'json', path: 'items[-1].id', operator: 'greaterThan', expected: '1' }),
    testRow({ source: 'header', path: 'Content-Type', operator: 'matches', expected: 'json$' }),
    testRow({ source: 'json', path: 'data.id', operator: 'equals', expected: '{{id}}' }),
  ];
  const extracts = [extractRow({ variable: 'token', path: 'data.token' }), extractRow({ variable: 'ids', path: 'items', scope: 'collection' })];

  it('run in Postman with the same results', () => {
    const lines = toPostmanTestScript(rows, extracts);
    const results: Array<[string, boolean]> = [];
    const saved: Record<string, string> = {};
    const body = JSON.parse(response().body);
    const expect = (actual: unknown) => {
      const check = (passed: boolean) => {
        if (!passed) throw new Error('failed');
      };
      const chain = (negate: boolean) => ({
        eql: (value: unknown) => check((JSON.stringify(actual) === JSON.stringify(value)) !== negate),
        include: (value: unknown) => check((Array.isArray(actual) ? actual.includes(value) : String(actual).includes(String(value))) !== negate),
        match: (pattern: RegExp) => check(pattern.test(String(actual)) !== negate),
        get exist() {
          return check((actual !== null && actual !== undefined) !== negate);
        },
        be: { below: (value: number) => check(Number(actual) < value), above: (value: number) => check(Number(actual) > value) },
      });
      return { to: { ...chain(false), not: chain(true) } };
    };
    const pm = {
      response: { code: 201, responseTime: 120, text: () => response().body, json: () => body, headers: { get: () => 'application/json' } },
      variables: { replaceIn: (text: string) => text.replace('{{id}}', '42') },
      expect,
      test: (name: string, run: () => void) => {
        try {
          run();
          results.push([name, true]);
        } catch {
          results.push([name, false]);
        }
      },
      environment: { set: (name: string, value: string) => (saved[`env.${name}`] = value) },
      collectionVariables: { set: (name: string, value: string) => (saved[`col.${name}`] = value) },
    };
    new Function('pm', lines.join('\n'))(pm);
    assert.deepEqual(results, [
      ['status equals 201', true],
      ['data.tags contains paid', true],
      ['items[-1].id is greater than 1', true],
      ['header Content-Type matches regex json$', true],
      ['data.id equals {{id}}', true],
    ]);
    assert.deepEqual(saved, { 'env.token': 'abc.def', 'col.ids': '[{"id":1},{"id":2}]' });
  });

  it('are read back on import with the pre-request script; other test scripts are reported', () => {
    const exec = toPostmanTestScript(rows, extracts);
    const back = readPostmanEvents([
      { listen: 'test', script: { exec } },
      { listen: 'prerequest', script: { exec: ['console.log(1);', 'pm.environment.set("a", 2);'] } },
    ]);
    assert.deepEqual(back.tests, rows);
    assert.deepEqual(back.extracts, extracts);
    assert.equal(back.preRequest, 'console.log(1);\npm.environment.set("a", 2);');
    assert.equal(back.otherScripts, false);
    assert.equal(readPostmanEvents([{ listen: 'test', script: { exec: ['pm.test("x", () => {});'] } }]).otherScripts, true);
    assert.deepEqual(readPostmanEvents([{ listen: 'test', script: { exec: [''] } }]), { preRequest: '', tests: [], extracts: [], otherScripts: false });
    assert.deepEqual(toPostmanTestScript([], []), []);
  });
});
