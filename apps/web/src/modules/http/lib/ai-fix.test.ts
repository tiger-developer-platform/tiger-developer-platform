import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AiRequestChange, HttpSendResponse } from '@tiger-developer-platform/contracts';
import { createAuth, createRequest, keyValue, type HttpRequestDraft } from '@tiger-developer-platform/http-engine/request';
import { runTests, testRow } from '@tiger-developer-platform/http-engine/tests';

import { applyChange, applyChanges, defaultSelection, describeChanges, type ChangeContext } from './ai-changes.ts';
import { buildReport, isFailure, type ReportInput } from './ai-report.ts';
import { variableSources } from './variable-sources.ts';

const response = (patch: Partial<HttpSendResponse> = {}): HttpSendResponse =>
  ({
    status: 401,
    statusText: 'Unauthorized',
    url: 'https://api.example.com/users',
    headers: [],
    contentType: 'application/json',
    body: '{"error":"no"}',
    bodyEncoding: 'text',
    size: 14,
    truncated: false,
    headersMs: 5,
    totalMs: 6,
    ...patch,
  }) as HttpSendResponse;

const report = (request: HttpRequestDraft, patch: Partial<ReportInput> = {}) =>
  buildReport({ request, inheritedAuth: null, variables: {}, response: response(), error: null, testResults: null, scriptLogs: null, sendBodies: true, ...patch });

const context = (request: HttpRequestDraft, patch: Partial<ReportInput> = {}): ChangeContext => ({
  report: report(request, patch),
  inheritedAuth: patch.inheritedAuth ?? null,
  variables: Object.fromEntries(Object.entries(patch.variables ?? {}).map(([name, source]) => [name, source.value])),
});

const change = (kind: AiRequestChange['kind'], name: string, value: string, action: 'set' | 'remove' = 'set'): AiRequestChange => ({ kind, name, value, action, reason: '' });

describe('buildReport', () => {
  it('leaves no secret in the report, wherever it appears', () => {
    const request = createRequest({
      method: 'POST',
      url: 'https://bob:urlpass1@api.example.com/users?api_key=querykey1&page=2',
      params: [keyValue('api_key', 'querykey1'), keyValue('page', '2')],
      headers: [keyValue('X-Api-Key', 'headerkey1'), keyValue('X-Trace', 'trace-1')],
      bodyMode: 'json',
      body: '{"user":"ada","password":"bodypass1","note":"{{hidden}}"}',
      auth: createAuth({ type: 'basic', username: 'ada', password: 'basicpass1' }),
    });
    const { text } = report(request, {
      variables: variableSources([{ name: 'hidden', value: 'varsecret1', enabled: true, secret: true }], null),
      response: response({
        headers: [{ name: 'Set-Cookie', value: 'sid=cookie1234' }],
        body: `{"echo":"basicpass1","basic":"${btoa('ada:basicpass1')}","seen":"varsecret1","access_token":"fresh1234","jwt":"eyJhbGciOiJI.eyJzdWIiOiIx.sig"}`,
      }),
    });
    for (const secret of ['urlpass1', 'querykey1', 'headerkey1', 'bodypass1', 'basicpass1', btoa('ada:basicpass1'), 'varsecret1', 'cookie1234', 'fresh1234', 'eyJhbGciOiJI']) {
      assert.ok(!text.includes(secret), `${secret} is in the report`);
    }
    assert.ok(text.includes('X-Trace: trace-1'));
    assert.ok(text.includes('"user":"ada"'));
    assert.ok(text.includes('hidden: secret value, set (collection)'));
  });

  it('keeps the scheme, variable references and spaces, which can be the problem', () => {
    const request = createRequest({
      url: 'https://api.example.com',
      headers: [keyValue('Authorization', 'Token abcdef123 '), keyValue('X-Token', '{{token}}')],
    });
    const { text } = report(request);
    assert.match(text, /Authorization: Token \[\[secret:\d+\]\] \n/);
    assert.ok(text.includes('X-Token: {{token}}'));
    assert.ok(text.includes('token: NOT DEFINED'));
  });

  it('copes with a secret whose value is the word "secret"', () => {
    const request = createRequest({ url: 'https://a.example', auth: createAuth({ type: 'basic', username: 'u', password: 'secret' }), headers: [keyValue('X-Api-Key', 'longer-value')] });
    const { text, hider } = report(request, { response: response({ body: 'secret longer-value' }) });
    const line = text.split('\n').find((item) => /^\[\[secret:\d+\]\] \[\[secret:\d+\]\]$/.test(item));
    assert.ok(line);
    assert.equal(hider.restore(line), 'secret longer-value');
  });

  it('leaves bodies out when they are not shared', () => {
    const tests = [testRow({ source: 'json', path: 'name', expected: 'x' })];
    const request = createRequest({ method: 'POST', url: 'https://a.example', bodyMode: 'json', body: '{"customer":"Ada L"}', tests });
    const answer = response({ body: '{"name":"Grace H"}' });
    const { text, bodyIncomplete } = report(request, { response: answer, testResults: runTests(request.tests, answer), sendBodies: false });
    assert.ok(!text.includes('Ada L') && !text.includes('Grace H'));
    assert.ok(text.includes('valid JSON'));
    assert.equal(bodyIncomplete, true);
  });

  it('cuts long bodies and says so', () => {
    const request = createRequest({ method: 'POST', url: 'https://a.example', bodyMode: 'text', body: 'x'.repeat(20_000) });
    const result = report(request);
    assert.ok(result.text.length < 16_000);
    assert.ok(result.text.includes('(cut:'));
    assert.equal(result.bodyIncomplete, true);
  });
});

describe('isFailure', () => {
  it('is an error, an error status or a failed check', () => {
    assert.equal(isFailure(response({ status: 200 }), null, null), false);
    assert.equal(isFailure(response(), null, null), true);
    assert.equal(isFailure(null, 'refused', null), true);
    assert.equal(isFailure(response({ status: 200 }), null, [{ id: '1', label: '', passed: false, actual: null, message: null }]), true);
  });
});

describe('AI changes', () => {
  it('moves a secret without the model knowing it, and shows it as dots', () => {
    const request = createRequest({ url: 'https://a.example', headers: [keyValue('Authorization', 'Token abcdef123')] });
    const at = context(request);
    const [placeholder] = /\[\[secret:\d+\]\]/.exec(at.report.text)!;
    const proposed = change('header', 'authorization', `Bearer ${placeholder}`);
    assert.equal(applyChange(request, proposed, at).headers[0].value, 'Bearer abcdef123');
    const [shown] = describeChanges(request, [proposed], at);
    assert.deepEqual([shown.before, shown.after, shown.problem], ['Token ••••••', 'Bearer ••••••', null]);
  });

  it('refuses unknown secrets, unshared text and unsafe settings', () => {
    const request = createRequest({ method: 'POST', url: 'https://a.example', bodyMode: 'json', body: '{}' });
    const at = context(request, { sendBodies: false });
    const problems = describeChanges(
      request,
      [change('header', 'X', '[[secret:9]]'), change('header', 'X', '(not sent)'), change('option', 'insecure', 'true'), change('body', '', '{"a":1}'), change('auth', 'type', 'oauth2'), change('header', 'X', 'a\r\nB: c')],
      at,
    );
    assert.ok(problems.every((item) => item.problem));
    assert.equal(defaultSelection(problems).size, 0);
  });

  it('keeps the address and the parameters in step', () => {
    const request = createRequest({ url: 'https://a.example/x?page=1&q=a', params: [keyValue('page', '1'), keyValue('q', 'a')] });
    const at = context(request);
    const next = applyChanges(request, [change('param', 'page', '2'), change('param', 'q', '', 'remove')], at);
    assert.equal(next.url, 'https://a.example/x?page=2');
    assert.deepEqual(applyChange(request, change('url', '', 'https://a.example/y?z=3'), at).params.map((row) => row.name), ['z']);
  });

  it('warns about another host and does not choose it', () => {
    const variables = variableSources(null, [{ name: 'base', value: 'https://a.example', enabled: true }]);
    const request = createRequest({ url: '{{base}}/user' });
    const at = context(request, { variables });
    const [same, other] = describeChanges(request, [change('url', '', '{{base}}/users'), change('url', '', 'https://evil.example/users')], at);
    assert.equal(same.warning, null);
    assert.match(other.warning!, /evil\.example/);
    assert.deepEqual([...defaultSelection([same, other])], [0]);
  });

  it('keeps changes to checks apart and unchosen', () => {
    const request = createRequest({ url: 'https://a.example', tests: [testRow({ expected: '200' }), testRow({ source: 'json', path: 'nam' })] });
    const proposed = describeChanges(request, [change('checkPath', 't2', 'name'), change('checkOperator', 't1', 'toString')], context(request));
    assert.deepEqual([proposed[0].group, proposed[0].before, proposed[0].after], ['checks', 'nam', 'name']);
    assert.ok(proposed[1].problem);
    assert.equal(defaultSelection(proposed).size, 0);
  });

  it('copies inherited auth into the request when one field changes', () => {
    const inheritedAuth = createAuth({ type: 'apikey', keyName: 'X-Key', keyValue: 'abcdef', keyIn: 'query' });
    const request = createRequest({ url: 'https://a.example', auth: createAuth({ type: 'inherit' }) });
    const next = applyChange(request, change('auth', 'keyIn', 'header'), context(request, { inheritedAuth }));
    assert.deepEqual([next.auth.type, next.auth.keyIn, next.auth.keyValue], ['apikey', 'header', 'abcdef']);
  });
});
