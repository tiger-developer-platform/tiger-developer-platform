import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { createRequest } from './request.ts';
import { applyScriptRequest, runScripts, scriptRequestOf, scriptVariables, type ScriptHost, type ScriptState } from './script.ts';

const response = (partial: Partial<HttpSendResponse> = {}): HttpSendResponse => ({
  status: 200,
  statusText: 'OK',
  url: 'https://api.test/token',
  headers: [{ name: 'Content-Type', value: 'application/json' }],
  contentType: 'application/json',
  body: '{"access_token":"abc","expires_in":3600}',
  bodyEncoding: 'text',
  size: 40,
  truncated: false,
  headersMs: 5,
  totalMs: 12,
  ...partial,
});

const draft = createRequest({
  method: 'POST',
  url: 'https://api.test/users?page=1',
  headers: [
    { name: 'Accept', value: 'application/json', enabled: true },
    { name: 'X-Old', value: '1', enabled: false },
  ],
  bodyMode: 'json',
  body: '{"name":"{{name}}"}',
});

const state = (partial: Partial<ScriptState> = {}): ScriptState => ({
  variables: { environment: { baseUrl: 'https://api.test' }, collection: { clientId: 'app' } },
  locals: {},
  request: scriptRequestOf(draft),
  scopes: { environment: true, collection: true },
  environmentName: 'Dev',
  requestName: 'Create user',
  iteration: 1,
  ...partial,
});

const host = (send: ScriptHost['send'] = async () => response(), extra: Partial<ScriptHost> = {}): ScriptHost => ({ send, ...extra });

const run = (code: string, initial = state(), scriptHost = host()) => runScripts([{ source: 'Request', code }], initial, scriptHost);

describe('pre-request scripts', () => {
  it('sets, reads and removes variables by scope', async () => {
    const outcome = await run(`
      pm.environment.set('token', 'xyz');
      pm.collectionVariables.set('count', 3);
      pm.environment.unset('baseUrl');
      pm.variables.set('local', { a: 1 });
      console.log(pm.environment.get('token'), pm.variables.get('clientId'), pm.environment.name);
    `);
    assert.equal(outcome.error, null);
    assert.deepEqual(outcome.changes, { environment: { token: 'xyz', baseUrl: null }, collection: { count: '3' } });
    assert.deepEqual(outcome.state.locals, { local: '{"a":1}' });
    assert.deepEqual(scriptVariables(outcome.state), { clientId: 'app', count: '3', token: 'xyz', local: '{"a":1}' });
    assert.deepEqual(outcome.logs, [{ level: 'log', text: 'xyz app Dev', source: 'Request' }]);
  });

  it('fetches a token with pm.sendRequest (await and callback)', async () => {
    const sent: HttpSendRequest[] = [];
    const outcome = await run(
      `
      const res = await pm.sendRequest({
        url: '{{baseUrl}}/token',
        method: 'post',
        header: { 'Content-Type': 'application/json' },
        body: { mode: 'raw', raw: JSON.stringify({ client: pm.variables.get('clientId') }) },
      });
      pm.environment.set('token', res.json().access_token);
      pm.sendRequest('{{baseUrl}}/ping', (err, ping) => pm.variables.set('ping', ping.code));
    `,
      state(),
      host(async (request) => {
        sent.push(request);
        return response();
      }),
    );
    assert.equal(outcome.error, null);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].method, 'POST');
    assert.equal(sent[0].url, 'https://api.test/token');
    assert.equal(sent[0].body, '{"client":"app"}');
    assert.deepEqual(sent[0].headers, [{ name: 'Content-Type', value: 'application/json' }]);
    assert.equal(sent[1].url, 'https://api.test/ping');
    assert.equal(outcome.changes.environment.token, 'abc');
    assert.equal(outcome.state.locals.ping, '200');
  });

  it('changes the request being sent', async () => {
    const outcome = await run(`
      pm.request.headers.upsert({ key: 'authorization', value: 'Bearer {{token}}' });
      pm.request.headers.remove('Accept');
      pm.request.url.query.upsert({ key: 'page', value: '2' });
      pm.request.url.query.add({ key: 'q', value: 'a b' });
      pm.request.body.update(JSON.stringify({ ts: 1 }));
    `);
    assert.equal(outcome.error, null);
    const next = applyScriptRequest(draft, outcome.state.request);
    assert.equal(next.url, 'https://api.test/users?page=2&q=a%20b');
    assert.deepEqual(
      next.params.map((row) => [row.name, row.value]),
      [
        ['page', '2'],
        ['q', 'a b'],
      ],
    );
    assert.deepEqual(
      next.headers.map((row) => [row.name, row.value, row.enabled]),
      [
        ['authorization', 'Bearer {{token}}', true],
        ['X-Old', '1', false],
      ],
    );
    assert.equal(next.body, '{"ts":1}');
  });

  it('runs scripts in order and stops at the first that fails, keeping what was set', async () => {
    const outcome = await runScripts(
      [
        { source: 'Collection', code: `pm.environment.set('a', '1');` },
        { source: 'Folder Users', code: `pm.environment.set('b', pm.environment.get('a') + '2'); missing();` },
        { source: 'Request', code: `pm.environment.set('c', '3');` },
      ],
      state(),
      host(),
    );
    assert.equal(outcome.error, "Folder Users: ReferenceError: 'missing' is not defined (line 1)");
    assert.deepEqual(outcome.changes.environment, { a: '1', b: '12' });
  });

  it('explains what a script cannot do', async () => {
    assert.match((await run(`pm.environment.set('x', 1)`, state({ scopes: { environment: false, collection: true } }))).error ?? '', /No environment is selected/);
    assert.match((await run(`pm.globals.set('x', 1)`)).error ?? '', /pm.globals is not supported/);
    assert.match((await run(`fetch('https://example.com')`)).error ?? '', /'fetch' is not defined/);
    assert.match((await run(`this is not javascript`)).error ?? '', /SyntaxError/);
    const failed = await run(`await pm.sendRequest('https://x.test')`, state(), host(async () => Promise.reject(new Error('connect ECONNREFUSED'))));
    assert.match(failed.error ?? '', /ECONNREFUSED/);
  });

  it('stops scripts that run too long', async () => {
    const outcome = await run(`while (true) {}`, state(), host(undefined, { timeoutMs: 200 }));
    assert.match(outcome.error ?? '', /too long|did not finish/);
  });

  it('stops when cancelled while waiting for a request', async () => {
    const controller = new AbortController();
    const outcome = await run(
      `await pm.sendRequest('https://slow.test')`,
      state(),
      host(
        (_request, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('aborted')));
            setTimeout(() => controller.abort(), 20);
          }),
        { signal: controller.signal },
      ),
    );
    assert.equal(outcome.error, 'Request: Cancelled.');
  });

  it('has base64, hashes and HMAC', async () => {
    const outcome = await run(`
      pm.variables.set('b64', btoa('user:pass'));
      pm.variables.set('plain', atob('dXNlcjpwYXNz'));
      pm.variables.set('sha', await pm.crypto.hash('SHA-256', 'abc'));
      pm.variables.set('hmac', await pm.crypto.hmac('sha256', 'key', 'The quick brown fox jumps over the lazy dog', 'hex'));
      pm.variables.set('uuid', crypto.randomUUID());
    `);
    assert.equal(outcome.error, null);
    const locals = outcome.state.locals;
    assert.equal(locals.b64, 'dXNlcjpwYXNz');
    assert.equal(locals.plain, 'user:pass');
    assert.equal(locals.sha, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    assert.equal(locals.hmac, 'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    assert.match(locals.uuid, /^[0-9a-f-]{36}$/);
  });

  it('fills in built-in variables', async () => {
    const outcome = await run(`tdp.variables.set('id', tdp.variables.replaceIn('{{$guid}} {{$nope}}'));`);
    assert.equal(outcome.error, null);
    assert.match(outcome.state.locals.id, /^[0-9a-f-]{36} \{\{\$nope\}\}$/);
  });

  it('has the API as tdp and as pm, the same object', async () => {
    const outcome = await run(`
      tdp.environment.set('a', '1');
      pm.environment.set('b', tdp.environment.get('a') + '2');
      tdp.variables.set('same', String(tdp === pm));
    `);
    assert.equal(outcome.error, null);
    assert.deepEqual(outcome.changes.environment, { a: '1', b: '12' });
    assert.equal(outcome.state.locals.same, 'true');
  });

  it('does nothing without scripts', async () => {
    const outcome = await runScripts([{ source: 'Request', code: '  ' }], state(), host());
    assert.deepEqual(outcome, { state: state(), changes: { environment: {}, collection: {} }, logs: [], error: null });
  });
});
