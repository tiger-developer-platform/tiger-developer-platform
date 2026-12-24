import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollectionNode, HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { createRequest, toSendRequest } from './request.ts';
import {
  createDefinition,
  definitionJson,
  delayStep,
  locationOf,
  queryStep,
  requestStep,
  RESULT_BODY_LIMIT,
  runScenario,
  type ResolvedRequest,
  type ScenarioDefinition,
  type ScenarioStepResult,
} from './scenario.ts';
import { extractRow, testRow } from './tests.ts';

const node = (id: string, name: string, request: Record<string, unknown>, collectionId = 'c1'): HttpCollectionNode => ({
  id,
  name,
  kind: 'request',
  collectionId,
  parentId: null,
  request: createRequest(request) as unknown as Record<string, unknown>,
  auth: null,
  script: '',
  position: 0,
  updatedAt: '',
});

const nodes = new Map<string, HttpCollectionNode>([
  ['login', node('login', 'Log in', {
    method: 'POST',
    url: '{{base}}/login',
    tests: [testRow({ source: 'status', operator: 'equals', expected: '200' })],
    extracts: [extractRow({ variable: 'token', path: 'token', scope: 'collection' })],
  })],
  ['orders', node('orders', 'List orders', {
    url: '{{base}}/users/{{userId}}/orders',
    headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }],
  })],
  ['other', node('other', 'Other API', { url: '{{base}}/ping' }, 'c2')],
]);

const answer = (status: number, body: unknown): HttpSendResponse => ({
  status,
  statusText: '',
  url: '',
  headers: [],
  contentType: 'application/json',
  body: typeof body === 'string' ? body : JSON.stringify(body),
  bodyEncoding: 'text',
  size: 10,
  truncated: false,
  headersMs: 1,
  totalMs: 5,
});

function setup(definition: Partial<ScenarioDefinition>, environment: Record<string, string> = {}) {
  const sent: HttpSendRequest[] = [];
  const results: ScenarioStepResult[] = [];
  const waits: number[] = [];
  const run = (signal = new AbortController().signal) =>
    runScenario(createDefinition(definitionJson({ ...createDefinition(), ...definition })), signal, {
      resolve: (id) => {
        const found = nodes.get(id);
        return found ? ({ node: found, request: createRequest(found.request), folder: '', collectionId: found.collectionId, location: found.collectionId } satisfies ResolvedRequest) : null;
      },
      collectionVariables: (id): Record<string, string> => (id === 'c1' ? { base: 'http://one', userId: '1' } : { base: 'http://two' }),
      environmentVariables: environment,
      prepare: (item, variables) => toSendRequest(item.request, variables),
      send: async (request) => {
        sent.push(request);
        if (request.url.endsWith('/login')) return answer(200, { token: `t${sent.length}` });
        if (request.url.endsWith('/ping')) throw new Error('connect ECONNREFUSED');
        const auth = request.headers.find((header) => header.name === 'Authorization')?.value;
        return auth === 'Bearer {{token}}' ? answer(401, []) : answer(200, 'x'.repeat(RESULT_BODY_LIMIT + 10));
      },
      onResult: (result) => results.push(result),
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
  return { sent, results, waits, run };
}

describe('createDefinition', () => {
  it('fills defaults and drops unknown steps', () => {
    const definition = createDefinition({
      steps: [{ kind: 'request', nodeId: 'a' }, { kind: 'delay', ms: -5 }, { kind: 'nope' }, { kind: 'request' }],
      iterations: 99999,
    });
    assert.equal(definition.steps.length, 2);
    assert.equal(definition.steps[0].kind, 'request');
    assert.equal(definition.steps[1].kind === 'delay' && definition.steps[1].ms, 0);
    assert.equal(definition.iterations, 1000);
    assert.equal(definition.environment, 'active');
  });
});

describe('runScenario', () => {
  it('passes saved values to later steps and adds the step checks', async () => {
    const { sent, results, run } = setup({
      steps: [
        requestStep('login'),
        requestStep('orders', { label: 'Orders of the user', tests: [testRow({ source: 'status', operator: 'equals', expected: '200' })] }),
      ],
      variables: [{ id: 'v', name: 'userId', value: '42', enabled: true}],
    });
    const summary = await run();
    assert.equal(sent[1].url, 'http://one/users/42/orders');
    assert.equal(sent[1].headers.find((header) => header.name === 'Authorization')?.value, 'Bearer t1');
    assert.deepEqual(summary, { ...summary, steps: 2, failedSteps: 0, checks: 2, failedChecks: 0, stopped: false });
    assert.equal(results[1].name, 'Orders of the user');
    assert.equal(results[1].url, 'http://one/users/42/orders');
    assert.equal(results[1].response?.body.length, RESULT_BODY_LIMIT);
    assert.equal(results[1].response?.cut, true);
  });

  it('can leave out the request own checks and saves', async () => {
    const { results, run } = setup({ steps: [requestStep('login', { requestChecks: false }), requestStep('orders')] });
    const summary = await run();
    assert.equal(results[0].tests.length, 0);
    assert.equal(results[1].status, 401);
    assert.equal(summary.failedSteps, 0);
  });

  it('lets the environment win over the collection and the scenario win over both', async () => {
    const { sent, run } = setup({ steps: [requestStep('other')], variables: [] }, { base: 'http://env' });
    await run();
    assert.equal(sent[0].url, 'http://env/ping');
    const second = setup({ steps: [requestStep('other')], variables: [{ id: 'v', name: 'base', value: 'http://scn', enabled: true}] }, { base: 'http://env' });
    await second.run();
    assert.equal(second.sent[0].url, 'http://scn/ping');
  });

  it('reports deleted requests and errors, and stops on failure', async () => {
    const { results, run } = setup({ steps: [requestStep('gone'), requestStep('other'), requestStep('login')], stopOnFailure: true });
    const summary = await run();
    assert.equal(results.length, 1);
    assert.match(results[0].error ?? '', /deleted/);
    assert.equal(summary.stopped, true);

    const second = setup({ steps: [requestStep('other'), requestStep('login')] });
    const all = await second.run();
    assert.equal(second.results[0].error, 'connect ECONNREFUSED');
    assert.deepEqual([all.steps, all.failedSteps, all.stopped], [2, 1, false]);
  });

  it('skips disabled steps, waits on delay steps and repeats iterations', async () => {
    const { sent, results, waits, run } = setup({
      steps: [requestStep('login'), delayStep(250), { ...requestStep('orders'), enabled: false }, requestStep('login')],
      iterations: 2,
      delayMs: 10,
    });
    const summary = await run();
    assert.equal(sent.length, 4);
    assert.deepEqual(
      results.map((result) => [result.iteration, result.position, result.kind]),
      [
        [1, 1, 'request'],
        [1, 2, 'delay'],
        [1, 4, 'request'],
        [2, 1, 'request'],
        [2, 2, 'delay'],
        [2, 4, 'request'],
      ],
    );
    assert.deepEqual(waits, [250, 10, 10, 250, 10]);
    assert.equal(summary.steps, 4);
  });

  it('shares a generated scenario value between steps and shows the address as sent', async () => {
    const { run, sent, results } = setup({
      steps: [requestStep('orders'), requestStep('orders')],
      variables: [{ id: 'v', name: 'userId', value: '{{$guid}}', enabled: true }],
    });
    await run();
    assert.match(sent[0].url, /\/users\/[0-9a-f-]{36}\/orders$/);
    assert.equal(sent[1].url, sent[0].url);
    assert.equal(results[0].url, sent[0].url);
  });

  it('stops when cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { sent, run } = setup({ steps: [requestStep('login')] });
    const summary = await run(controller.signal);
    assert.equal(sent.length, 0);
    assert.equal(summary.stopped, true);
  });
});

describe('locationOf', () => {
  it('joins the collection and folder names', () => {
    const folder: HttpCollectionNode = { ...node('f', 'Orders', {}), kind: 'folder', request: null };
    const child = { ...node('r', 'List', {}), parentId: 'f' };
    assert.equal(locationOf(child, new Map([['f', folder]]), 'Shop'), 'Shop / Orders');
  });
});

describe('data files', () => {
  it('runs one iteration per row, with the row above the scenario variables', async () => {
    const { sent, results, run } = setup({
      variables: [{ id: 'v', name: 'userId', value: 'scenario', enabled: true }],
      steps: [requestStep('orders', { requestChecks: false, tests: [testRow({ source: 'status', operator: 'equals', expected: '401' })] })],
      iterations: 7,
      data: { fileName: 'users.csv', columns: ['userId'], rows: [{ userId: '5' }, { userId: '6' }] },
    });
    const summary = await run();
    assert.deepEqual(
      sent.map((request) => request.url),
      ['http://one/users/5/orders', 'http://one/users/6/orders'],
    );
    assert.equal(summary.steps, 2);
    assert.deepEqual(
      results.map((result) => [result.iteration, result.data?.userId]),
      [
        [1, '5'],
        [2, '6'],
      ],
    );
  });

  it('gives scripts the row', async () => {
    let seen: Record<string, string> | null = null;
    const definition = createDefinition(definitionJson({ ...createDefinition(), steps: [requestStep('orders')], data: { fileName: 'd.json', columns: ['userId'], rows: [{ userId: '9' }] } }));
    await runScenario(definition, new AbortController().signal, {
      resolve: (id) => {
        const found = nodes.get(id)!;
        return { node: found, request: createRequest(found.request), folder: '', collectionId: found.collectionId, location: '' };
      },
      collectionVariables: () => ({}),
      environmentVariables: {},
      prepare: (item, variables) => toSendRequest(item.request, variables),
      send: async () => answer(200, []),
      preRequest: async (_item, variables, _iteration, _signal, data) => {
        seen = data;
        assert.equal(variables.environment.userId, '9');
        return null;
      },
      onResult: () => {},
    });
    assert.deepEqual(seen, { userId: '9' });
  });
});

describe('data file precedence', () => {
  it('keeps the row over values saved by earlier steps', async () => {
    const { sent, run } = setup({
      steps: [
        requestStep('login', { requestChecks: false, extracts: [extractRow({ variable: 'userId', path: 'token', scope: 'collection' })] }),
        requestStep('orders', { requestChecks: false }),
      ],
      data: { fileName: 'd.csv', columns: ['userId'], rows: [{ userId: '5' }, { userId: '6' }] },
    });
    await run();
    assert.deepEqual(
      sent.filter((request) => request.url.includes('/users/')).map((request) => request.url),
      ['http://one/users/5/orders', 'http://one/users/6/orders'],
    );
  });
});

describe('database steps', () => {
  it('runs the query with run variables, checks the rows and passes values on', async () => {
    const queries: string[] = [];
    const results: ScenarioStepResult[] = [];
    const sent: HttpSendRequest[] = [];
    const definition = createDefinition(
      definitionJson({
        ...createDefinition(),
        variables: [{ id: 'v', name: 'email', value: 'ada@x.com', enabled: true }],
        steps: [
          queryStep('db', {
            query: 'SELECT id FROM users WHERE email = {{email}} AND host = {{base}}',
            tests: [testRow({ source: 'status', operator: 'equals', expected: '1' }), testRow({ source: 'json', path: '[0].id', operator: 'equals', expected: '8' })],
            extracts: [extractRow({ variable: 'userId', path: '[0].id' })],
          }),
          requestStep('orders', { requestChecks: false }),
          queryStep('gone', { query: 'SELECT 1' }),
        ],
      }),
    );
    const summary = await runScenario(definition, new AbortController().signal, {
      resolve: (id) => {
        const found = nodes.get(id)!;
        return { node: found, request: createRequest(found.request), folder: '', collectionId: found.collectionId, location: '' };
      },
      collectionVariables: () => ({ base: 'http://one' }),
      environmentVariables: {},
      prepare: (item, variables) => toSendRequest(item.request, variables),
      send: async (request) => {
        sent.push(request);
        return answer(200, []);
      },
      connection: (id) => (id === 'db' ? { name: 'Shop DB', type: 'postgresql' } : null),
      query: async (_id, query) => {
        queries.push(query);
        return { columns: ['id'], rows: [{ id: 7 }], rowCount: 1, durationMs: 4, truncated: false, statementCount: 1 };
      },
      onResult: (result) => results.push(result),
    });
    assert.deepEqual(queries, ["SELECT id FROM users WHERE email = 'ada@x.com' AND host = 'http://one'"]);
    assert.deepEqual(
      results[0].tests.map((test) => [test.label, test.passed]),
      [
        ['row count equals 1', true],
        ['[0].id equals 8', false],
      ],
    );
    assert.equal(results[0].query?.connectionName, 'Shop DB');
    assert.equal(sent[0].url, 'http://one/users/7/orders');
    assert.match(results[2].error ?? '', /connection of this step was deleted/);
    assert.equal(summary.steps, 3);
    assert.equal(summary.failedSteps, 2);
  });
});

describe('flow control', () => {
  const db = (answers: number[]) => {
    const queries: string[] = [];
    const deps = {
      resolve: () => null,
      collectionVariables: () => ({}),
      environmentVariables: {},
      prepare: () => {
        throw new Error('unused');
      },
      send: async () => answer(200, []),
      connection: () => ({ name: 'DB', type: 'sqlite' as const }),
      query: async (_id: string, query: string) => {
        queries.push(query);
        const count = answers[Math.min(queries.length - 1, answers.length - 1)];
        return { columns: ['n'], rows: Array.from({ length: count }, (_, n) => ({ n })), rowCount: count, durationMs: 1, truncated: false, statementCount: 1 };
      },
    };
    return { queries, deps };
  };
  const waitFor = (attempts: number) =>
    queryStep('db', {
      query: 'SELECT 1',
      tests: [testRow({ source: 'status', operator: 'greaterThan', expected: '0' })],
      extracts: [extractRow({ variable: 'count', source: 'status' })],
      retry: { attempts, intervalMs: 250 },
    });

  it('retries until the checks pass and saves values from the last try', async () => {
    const { queries, deps } = db([0, 0, 2]);
    const results: ScenarioStepResult[] = [];
    const waits: number[] = [];
    const definition = createDefinition(
      definitionJson({
        ...createDefinition(),
        steps: [waitFor(5), queryStep('db', { query: 'SELECT {{count}}', condition: { variable: 'count', operator: 'equals', value: '2' } })],
      }),
    );
    const summary = await runScenario(definition, new AbortController().signal, {
      ...deps,
      onResult: (result) => results.push(result),
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    assert.equal(results[0].attempts, 3);
    assert.deepEqual(waits, [250, 250]);
    assert.equal(results[0].tests[0].passed, true);
    assert.deepEqual(queries.slice(3), ['SELECT 2']);
    assert.equal(summary.failedSteps, 0);
  });

  it('fails after the last try and skips steps whose condition does not hold', async () => {
    const { queries, deps } = db([0]);
    const results: ScenarioStepResult[] = [];
    const definition = createDefinition(
      definitionJson({
        ...createDefinition(),
        steps: [waitFor(2), queryStep('db', { query: 'SELECT 2', condition: { variable: 'missing', operator: 'isSet', value: '' } })],
      }),
    );
    const summary = await runScenario(definition, new AbortController().signal, { ...deps, onResult: (result) => results.push(result), sleep: async () => {} });
    assert.equal(results[0].attempts, 2);
    assert.equal(queries.length, 2);
    assert.equal(results[1].skipped, '{{missing}} is set');
    assert.equal(summary.steps, 1);
    assert.equal(summary.failedSteps, 1);
  });
});
