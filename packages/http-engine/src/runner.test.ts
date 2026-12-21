import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollectionNode, HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { createRequest, toSendRequest } from './request.ts';
import { runCollection, runOrder, type RunStep } from './runner.ts';
import { extractRow, testRow } from './tests.ts';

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

const request = (partial: Record<string, unknown>) => createRequest(partial) as unknown as Record<string, unknown>;

const nodes: HttpCollectionNode[] = [
  node({ id: 'login', kind: 'request', name: 'Log in', position: 0, request: request({
    method: 'POST',
    url: '{{base}}/login',
    tests: [testRow({ source: 'status', operator: 'equals', expected: '200' })],
    extracts: [extractRow({ variable: 'token', path: 'token' }), extractRow({ variable: 'user', path: 'user.id', scope: 'collection' })],
  }) }),
  node({ id: 'f1', kind: 'folder', name: 'Orders', position: 1 }),
  node({ id: 'list', kind: 'request', name: 'List', parentId: 'f1', position: 1, request: request({
    url: '{{base}}/users/{{user}}/orders',
    headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }],
    tests: [testRow({ source: 'json', path: 'length', operator: 'greaterThan', expected: '0' })],
  }) }),
  node({ id: 'f2', kind: 'folder', name: 'Old', parentId: 'f1', position: 0 }),
  node({ id: 'old', kind: 'request', name: 'Old one', parentId: 'f2', position: 0, request: request({ url: '{{base}}/old' }) }),
  node({ id: 'other', kind: 'request', name: 'Elsewhere', collectionId: 'c2', request: request({ url: 'x' }) }),
];

const answer = (status: number, body: unknown): HttpSendResponse => ({
  status,
  statusText: '',
  url: '',
  headers: [],
  contentType: 'application/json',
  body: JSON.stringify(body),
  bodyEncoding: 'text',
  size: 0,
  truncated: false,
  headersMs: 1,
  totalMs: 5,
});

/** A fake API: logs in, then lists orders only with the token from the login. */
function fakeApi(sent: HttpSendRequest[]) {
  return async (outgoing: HttpSendRequest) => {
    sent.push(outgoing);
    if (outgoing.url.endsWith('/login')) return answer(200, { token: `t${sent.length}`, user: { id: 7 } });
    if (outgoing.url.endsWith('/old')) throw new Error('connect ECONNREFUSED');
    const auth = outgoing.headers.find((header) => header.name === 'Authorization')?.value;
    return auth?.startsWith('Bearer t') ? answer(200, [{ id: 1 }]) : answer(401, []);
  };
}

describe('collection runner', () => {
  it('orders requests depth first and runs a folder alone', () => {
    assert.deepEqual(
      runOrder(nodes, 'c1', null).map((item) => [item.node.id, item.folder]),
      [['login', ''], ['old', 'Orders / Old'], ['list', 'Orders']],
    );
    assert.deepEqual(runOrder(nodes, 'c1', 'f2').map((item) => item.node.id), ['old']);
  });

  it('passes saved values to the next requests and counts results', async () => {
    const sent: HttpSendRequest[] = [];
    const steps: RunStep[] = [];
    const persisted: unknown[] = [];
    const summary = await runCollection(
      runOrder(nodes, 'c1', null),
      { iterations: 2, delayMs: 0, stopOnFailure: false, signal: new AbortController().signal },
      {
        collectionVariables: { base: 'https://api.test', user: '0' },
        environmentVariables: { base: 'https://env.test' },
        prepare: (item, variables) => toSendRequest(item.request, variables),
        send: fakeApi(sent),
        onStep: (step) => steps.push(step),
        onVariables: (values) => void persisted.push(values),
      },
    );
    assert.deepEqual(
      sent.map((item) => item.url),
      ['https://env.test/login', 'https://env.test/old', 'https://env.test/users/7/orders', 'https://env.test/login', 'https://env.test/old', 'https://env.test/users/7/orders'],
    );
    assert.equal(sent[2].headers.find((header) => header.name === 'Authorization')?.value, 'Bearer t1');
    assert.equal(sent[5].headers.find((header) => header.name === 'Authorization')?.value, 'Bearer t4');
    assert.deepEqual(steps.map((step) => [step.name, step.iteration, step.status, step.error, step.tests.map((test) => test.passed)]), [
      ['Log in', 1, 200, null, [true]],
      ['Old one', 1, null, 'connect ECONNREFUSED', []],
      ['List', 1, 200, null, [true]],
      ['Log in', 2, 200, null, [true]],
      ['Old one', 2, null, 'connect ECONNREFUSED', []],
      ['List', 2, 200, null, [true]],
    ]);
    assert.deepEqual(persisted.at(-1), { collection: { user: '7' }, environment: { token: 't4' } });
    assert.deepEqual({ ...summary, totalMs: 0 }, { requests: 6, failedRequests: 2, checks: 4, failedChecks: 0, stopped: false, totalMs: 0 });
  });

  it('stops on the first failure, or when asked to', async () => {
    const sent: HttpSendRequest[] = [];
    const base = { collectionVariables: { base: 'https://api.test' }, environmentVariables: {}, prepare: (item: { request: ReturnType<typeof createRequest> }, variables: Record<string, string>) => toSendRequest(item.request, variables) };
    const stopped = await runCollection(
      runOrder(nodes, 'c1', null),
      { iterations: 3, delayMs: 0, stopOnFailure: true, signal: new AbortController().signal },
      { ...base, send: fakeApi(sent), onStep: () => undefined },
    );
    assert.deepEqual([stopped.requests, stopped.failedRequests, stopped.stopped], [2, 1, true]);

    const controller = new AbortController();
    let count = 0;
    const cancelled = await runCollection(
      runOrder(nodes, 'c1', null),
      { iterations: 1, delayMs: 50, stopOnFailure: false, signal: controller.signal },
      {
        ...base,
        send: fakeApi([]),
        onStep: () => {
          count += 1;
          controller.abort();
        },
        sleep: async () => undefined,
      },
    );
    assert.deepEqual([count, cancelled.requests, cancelled.stopped], [1, 1, true]);
  });
});
