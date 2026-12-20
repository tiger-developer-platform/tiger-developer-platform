import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  createRequest,
  keyValue,
  paramsFromUrl,
  prettyBody,
  toCurl,
  toSendRequest,
  unresolvedVariables,
  urlLabel,
  urlWithParams,
  variableNames,
  variablesOf,
  withScheme,
} from './request.ts';

describe('query parameters', () => {
  it('reads the URL into rows and keeps disabled ones', () => {
    const disabled = { ...keyValue('debug', '1'), enabled: false };
    const params = paramsFromUrl('https://api.test/items?page=2&q=a%20b+c&flag#top', [disabled]);
    assert.deepEqual(
      params.map(({ name, value, enabled }) => [name, value, enabled]),
      [
        ['page', '2', true],
        ['q', 'a b c', true],
        ['flag', '', true],
        ['debug', '1', false],
      ],
    );
  });

  it('keeps the ids of unchanged rows', () => {
    const first = paramsFromUrl('/x?a=1&b=2', []);
    const second = paramsFromUrl('/x?a=1&b=3', first);
    assert.equal(second[0], first[0]);
    assert.equal(second[1].id, first[1].id);
    assert.equal(second[1].value, '3');
  });

  it('writes enabled rows back into the URL', () => {
    const rows = [keyValue('q', 'a b'), keyValue('flag'), { ...keyValue('off', '1'), enabled: false }, keyValue('', 'x')];
    assert.equal(urlWithParams('https://api.test/items?old=1#top', rows), 'https://api.test/items?q=a%20b&flag#top');
    assert.equal(urlWithParams('https://api.test/items?old=1', []), 'https://api.test/items');
  });

  it('adds a scheme and makes short labels', () => {
    assert.equal(withScheme(' localhost:3000/api '), 'http://localhost:3000/api');
    assert.equal(withScheme('https://x.test'), 'https://x.test');
    assert.equal(urlLabel('https://api.test/users/?page=1'), 'api.test/users');
  });
});

describe('building the request', () => {
  it('adds auth and content type unless a header sets them', () => {
    const draft = createRequest({
      method: 'POST',
      url: 'api.test/users',
      headers: [keyValue('X-Trace', '1'), { ...keyValue('X-Off', '1'), enabled: false }],
      bodyMode: 'json',
      body: '{"name":"Ada"}',
      auth: { type: 'basic', username: 'ada', password: 'şifre' },
    });
    const request = toSendRequest(draft);
    assert.equal(request.url, 'http://api.test/users');
    assert.deepEqual(request.headers, [
      { name: 'X-Trace', value: '1' },
      { name: 'Authorization', value: 'Basic YWRhOsWfaWZyZQ==' },
      { name: 'Content-Type', value: 'application/json' },
    ]);
    assert.equal(request.body, '{"name":"Ada"}');

    const own = toSendRequest({ ...draft, headers: [keyValue('content-type', 'application/vnd.api+json')] });
    assert.deepEqual(own.headers.map((header) => header.name), ['content-type', 'Authorization']);
  });

  it('encodes form bodies, sends GET bodies and no body with HEAD', () => {
    const form = createRequest({ method: 'PUT', bodyMode: 'form', form: [keyValue('a', '1 2'), keyValue('b', '&')] });
    assert.equal(toSendRequest(form).body, 'a=1+2&b=%26');
    const get = createRequest({ method: 'GET', bodyMode: 'json', body: '{"query":{}}' });
    assert.equal(toSendRequest(get).body, '{"query":{}}');
    assert.deepEqual(toSendRequest(get).headers, [{ name: 'Content-Type', value: 'application/json' }]);
    const head = createRequest({ method: 'HEAD', bodyMode: 'json', body: '{}' });
    assert.equal(toSendRequest(head).body, null);
    assert.deepEqual(toSendRequest(head).headers, []);
  });

  it('repairs stored drafts', () => {
    const draft = createRequest({ method: 'BREW', bodyMode: 'xml', options: { timeoutSeconds: 9999 }, params: [{ name: 1 }] });
    assert.equal(draft.method, 'GET');
    assert.equal(draft.bodyMode, 'none');
    assert.equal(draft.options.timeoutSeconds, 600);
    assert.equal(draft.options.followRedirects, true);
    assert.equal(draft.params[0].name, '');
  });

  it('makes a cURL command', () => {
    const draft = createRequest({
      method: 'POST',
      url: 'https://api.test/it',
      bodyMode: 'text',
      body: "it's",
      auth: { type: 'bearer', token: 't' },
    });
    assert.equal(
      toCurl(draft),
      `curl -X POST 'https://api.test/it' -H 'Authorization: Bearer t' -H 'Content-Type: text/plain' --data-raw 'it'\\''s' -L`,
    );
  });
});

describe('prettyBody', () => {
  it('indents JSON and leaves other text alone', () => {
    assert.deepEqual(prettyBody({ body: '{"a":[1]}', bodyEncoding: 'text', contentType: 'application/json' }), {
      text: '{\n  "a": [\n    1\n  ]\n}',
      language: 'json',
    });
    assert.deepEqual(prettyBody({ body: '{oops', bodyEncoding: 'text', contentType: 'application/json' }), {
      text: '{oops',
      language: 'text',
    });
    assert.equal(prettyBody({ body: '<p>', bodyEncoding: 'text', contentType: 'text/html' }).language, 'text');
  });
});

describe('variables', () => {
  const variables = variablesOf({
    variables: [
      { name: 'base', value: 'https://api.test', enabled: true },
      { name: 'token', value: 't0k', enabled: true },
      { name: 'off', value: 'x', enabled: false },
      { name: ' ', value: 'blank', enabled: true },
    ],
  });

  it('reads enabled, named variables', () => {
    assert.deepEqual(variables, { base: 'https://api.test', token: 't0k' });
  });

  it('fills them in everywhere and reports the unknown ones', () => {
    const draft = createRequest({
      method: 'POST',
      url: '{{base}}/users/{{ id }}',
      headers: [keyValue('X-Env', '{{off}}')],
      bodyMode: 'json',
      body: '{"token":"{{token}}"}',
      auth: { type: 'bearer', token: '{{token}}' },
    });
    const request = toSendRequest(draft, variables);
    assert.equal(request.url, 'https://api.test/users/{{ id }}');
    assert.deepEqual(request.headers, [
      { name: 'X-Env', value: '{{off}}' },
      { name: 'Authorization', value: 'Bearer t0k' },
      { name: 'Content-Type', value: 'application/json' },
    ]);
    assert.equal(request.body, '{"token":"t0k"}');
    assert.deepEqual(unresolvedVariables(draft, variables), ['id', 'off']);
    assert.deepEqual(variableNames('{{a}} {{ b }} {{a}} {{}}'), ['a', 'b']);
  });

  it('keeps variables unencoded in the query', () => {
    assert.equal(urlWithParams('{{base}}/x', [keyValue('id', '{{userId}}'), keyValue('q', 'a b')]), '{{base}}/x?id={{userId}}&q=a%20b');
  });
});
