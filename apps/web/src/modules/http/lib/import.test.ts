import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isCurlCommand, parseCurl, shellWords } from './curl.ts';
import { parsePostman } from './postman.ts';
import {
  createAuth,
  createRequest,
  DEFAULT_REDIRECT_URI,
  describeAuth,
  oauthConfig,
  unresolvedVariables,
  multipartRow,
  NO_AUTH,
  toCurl,
  toSendRequest,
  withInheritedAuth,
  withoutSecrets,
} from '@tiger-developer-platform/http-engine/request';

const rows = (list: Array<{ name: string; value: string; enabled: boolean }>) =>
  list.map(({ name, value, enabled }) => [name, value, enabled]);

describe('shellWords', () => {
  it('handles quotes, escapes and continuations', () => {
    assert.deepEqual(shellWords(`curl 'a b' "c \\"d\\"" e\\ f $'g\\nh' \\\n  -L`), ['curl', 'a b', 'c "d"', 'e f', 'g\nh', '-L']);
  });

  it('reads commands copied for cmd and PowerShell', () => {
    assert.deepEqual(shellWords('curl ^"https://x.test/^" ^\n  --data-raw ^"^{^\\^"a^\\^":1^}^"'), [
      'curl',
      'https://x.test/',
      '--data-raw',
      '{"a":1}',
    ]);
    assert.deepEqual(shellWords('curl.exe "https://x.test" `\n -H "A: b"'), ['curl.exe', 'https://x.test', '-H', 'A: b']);
  });
});

describe('parseCurl', () => {
  it('reads a JSON POST with headers and a bearer token', () => {
    const { request, warnings } = parseCurl(
      `curl -sSL -XPOST 'https://api.test/users?team=1' -H 'Content-Type: application/json' -H 'Authorization: Bearer abc' -H 'X-Id: 7' --data-raw '{"name":"Ada"}' --compressed`,
    );
    assert.equal(request.method, 'POST');
    assert.equal(request.url, 'https://api.test/users?team=1');
    assert.deepEqual(rows(request.params), [['team', '1', true]]);
    assert.deepEqual(rows(request.headers), [['X-Id', '7', true]]);
    assert.equal(request.bodyMode, 'json');
    assert.equal(request.body, '{"name":"Ada"}');
    assert.deepEqual(request.auth, { ...NO_AUTH, type: 'bearer', token: 'abc' });
    assert.equal(request.options.followRedirects, true);
    assert.deepEqual(warnings, []);
  });

  it('reads form data, basic auth and -G', () => {
    const form = parseCurl(`curl https://x.test/login -u ada:s3cret -d user=ada -d 'note=a b'`).request;
    assert.equal(form.method, 'POST');
    assert.equal(form.bodyMode, 'form');
    assert.deepEqual(rows(form.form), [['user', 'ada', true], ['note', 'a b', true]]);
    assert.deepEqual(form.auth, { ...NO_AUTH, type: 'basic', username: 'ada', password: 's3cret' });
    assert.equal(form.options.followRedirects, false);

    const get = parseCurl(`curl -G https://x.test/search --data-urlencode 'q=a b' -m 5`).request;
    assert.equal(get.method, 'GET');
    assert.equal(get.url, 'https://x.test/search?q=a+b');
    assert.equal(get.options.timeoutSeconds, 5);
  });

  it('round-trips the cURL the app copies', () => {
    const source = createRequest({
      method: 'PUT',
      url: 'https://x.test/a',
      bodyMode: 'text',
      body: "it's",
      headers: [{ id: '1', name: 'Content-Type', value: 'text/plain', enabled: true }],
    });
    const parsed = parseCurl(
      `curl -X PUT 'https://x.test/a' -H 'Content-Type: text/plain' --data-raw 'it'\\''s' -L`,
    ).request;
    assert.deepEqual(toSendRequest(parsed), toSendRequest(source));
  });

  it('reads multipart fields, files and -k', () => {
    const { request, warnings } = parseCurl(
      `curl -k https://x.test/upload -F 'title=Hi' -F 'doc=@/tmp/a b.pdf;type=application/pdf' --form-string 'raw=@not-a-file'`,
    );
    assert.equal(request.method, 'POST');
    assert.equal(request.bodyMode, 'multipart');
    assert.equal(request.options.insecure, true);
    assert.deepEqual(
      request.multipart.map((row) => [row.kind, row.name, row.value, row.file]),
      [
        ['text', 'title', 'Hi', null],
        ['file', 'doc', '', { fileName: 'a b.pdf', size: 0, contentType: 'application/pdf', path: '/tmp/a b.pdf' }],
        ['text', 'raw', '@not-a-file', null],
      ],
    );
    assert.deepEqual(warnings, []);
  });

  it('rejects text that is not a cURL command with a URL', () => {
    assert.equal(isCurlCommand('curl https://x'), true);
    assert.equal(isCurlCommand('https://x'), false);
    assert.throws(() => parseCurl('curl -L'), /no URL/);
  });
});

describe('API key auth and secrets', () => {
  it('sends the key as a header or a query parameter', () => {
    const header = createRequest({
      url: 'https://x.test/a',
      auth: { type: 'apikey', keyName: 'X-Key', keyValue: '{{k}}', keyIn: 'header' },
    });
    const sent = toSendRequest(header, { k: 'secret' });
    assert.deepEqual(sent.headers, [{ name: 'X-Key', value: 'secret' }]);
    assert.equal(sent.url, 'https://x.test/a');

    const query = createRequest({
      url: 'https://x.test/a?b=1#top',
      auth: { type: 'apikey', keyName: 'api key', keyValue: 'a&b', keyIn: 'query' },
    });
    assert.equal(toSendRequest(query).url, 'https://x.test/a?b=1&api%20key=a%26b#top');
    assert.deepEqual(toSendRequest(query).headers, []);
    // A parameter of the same name in the URL wins.
    assert.equal(toSendRequest({ ...query, url: 'https://x.test/?api%20key=mine' }).url, 'https://x.test/?api%20key=mine');
  });

  it('keeps variable references but drops literal secrets', () => {
    const auth = createAuth({ type: 'basic', username: 'ada', password: 'pw', token: '{{t}}', keyValue: ' {{k}} ', clientSecret: 'cs' });
    assert.deepEqual(withoutSecrets(auth), { ...auth, password: '', clientSecret: '' });
  });
});

describe('OAuth 2.0', () => {
  const oauth = {
    type: 'oauth2',
    grantType: 'client_credentials',
    tokenUrl: '{{idp}}/token',
    clientId: 'app',
    clientSecret: '{{secret}}',
    scope: ' read ',
  };

  it('asks the service to add the token of the owner', () => {
    const draft = createRequest({ url: 'https://x.test/me', auth: oauth, options: { insecure: true } });
    const sent = toSendRequest(draft, { idp: 'https://id.test', secret: 's' }, null, {}, 'node-1');
    assert.deepEqual(sent.headers, []);
    assert.deepEqual(sent.oauth, {
      owner: 'node-1',
      config: {
        grantType: 'client_credentials',
        tokenUrl: 'https://id.test/token',
        clientId: 'app',
        clientSecret: 's',
        scope: 'read',
        clientAuth: 'basic',
        insecure: true,
      },
    });
    // Without an owner (e.g. copied as cURL) there is no token request; cURL gets a placeholder.
    assert.equal(toSendRequest(draft).oauth, undefined);
    assert.match(toCurl(draft, { idp: 'https://id.test' }), /-H 'Authorization: Bearer <access token>'/);
    assert.deepEqual(unresolvedVariables(draft, {}).sort(), ['idp', 'secret']);
  });

  it('sends authorization code settings with the redirect and PKCE', () => {
    const draft = createRequest({
      auth: { ...oauth, grantType: 'authorization_code', authUrl: 'id.test/authorize', tokenUrl: 'https://id.test/token', clientSecret: '' },
    });
    assert.equal(draft.auth.redirectUri, DEFAULT_REDIRECT_URI);
    assert.deepEqual(oauthConfig(draft.auth), {
      grantType: 'authorization_code',
      tokenUrl: 'https://id.test/token',
      clientId: 'app',
      scope: 'read',
      clientAuth: 'basic',
      authUrl: 'http://id.test/authorize',
      redirectUri: DEFAULT_REDIRECT_URI,
      usePkce: true,
    });
    assert.equal(describeAuth(draft.auth), 'OAuth 2.0 (authorization code)');
  });

  it('sends device code settings with the device authorization URL', () => {
    const draft = createRequest({
      auth: { ...oauth, grantType: 'device_code', authUrl: 'https://id.test/device', tokenUrl: 'https://id.test/token', clientSecret: '' },
    });
    assert.deepEqual(oauthConfig(draft.auth), {
      grantType: 'device_code',
      tokenUrl: 'https://id.test/token',
      clientId: 'app',
      scope: 'read',
      clientAuth: 'basic',
      authUrl: 'https://id.test/device',
    });
    assert.equal(describeAuth(draft.auth), 'OAuth 2.0 (device code)');
    assert.equal(createRequest({ auth: { ...oauth, grantType: 'device_code' } }).auth.grantType, 'device_code');
  });

  it('imports Postman OAuth 2.0 settings without tokens', () => {
    const result = parsePostman(
      JSON.stringify({
        info: { name: 'O', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        auth: {
          type: 'oauth2',
          oauth2: [
            { key: 'grant_type', value: 'password_credentials' },
            { key: 'accessTokenUrl', value: 'https://id.test/token' },
            { key: 'clientId', value: 'app' },
            { key: 'username', value: 'ada' },
            { key: 'client_authentication', value: 'body' },
            { key: 'accessToken', value: 'old' },
          ],
        },
        item: [],
      }),
    );
    assert.equal(result.kind, 'collection');
    if (result.kind !== 'collection') return;
    assert.deepEqual(
      [result.auth?.type, result.auth?.grantType, result.auth?.tokenUrl, result.auth?.username, result.auth?.clientAuth],
      ['oauth2', 'password', 'https://id.test/token', 'ada', 'body'],
    );
    assert.deepEqual(result.warnings, ['OAuth 2.0 tokens were left out (collection); get a new one in the Auth settings.']);
  });
});

describe('GET with a body', () => {
  it('keeps the method through cURL', () => {
    const get = createRequest({ method: 'GET', url: 'http://es.test/_search', bodyMode: 'json', body: '{"q":1}' });
    const command = toCurl(get);
    assert.match(command, /^curl -X GET /);
    const back = parseCurl(command).request;
    assert.deepEqual([back.method, back.bodyMode, back.body], ['GET', 'json', '{"q":1}']);
    assert.equal(toCurl(createRequest({ method: 'GET', url: 'http://es.test/' })), "curl 'http://es.test/' -L");
  });
});

describe('multipart and TLS', () => {
  it('sends fields and files and copies them as cURL', () => {
    const onDisk = multipartRow('doc', '', { fileName: 'a.pdf', size: 3, contentType: 'application/pdf', path: 'C:/a.pdf' });
    const inMemory = multipartRow('img', '', { fileName: 'b.png', size: 3, contentType: '', path: null });
    const draft = createRequest({
      method: 'POST',
      url: 'https://x.test/{{p}}',
      bodyMode: 'multipart',
      multipart: [multipartRow('title', '{{t}}'), onDisk, inMemory, { ...multipartRow('off', 'x'), enabled: false }],
      options: { insecure: true },
    });
    const request = toSendRequest(draft, { p: 'up', t: 'Hi' }, null, { [inMemory.id]: 'AAA=' });
    assert.equal(request.body, null);
    assert.equal(request.insecure, true);
    assert.deepEqual(request.headers, []);
    assert.deepEqual(request.multipart, [
      { name: 'title', value: 'Hi' },
      { name: 'doc', file: { fileName: 'a.pdf', contentType: 'application/pdf', path: 'C:/a.pdf' } },
      { name: 'img', file: { fileName: 'b.png', contentBase64: 'AAA=' } },
    ]);
    assert.equal(
      toCurl(draft, { p: 'up', t: 'Hi' }),
      `curl -X POST 'https://x.test/up' --form-string 'title=Hi' -F 'doc=@C:/a.pdf;type=application/pdf' -F 'img=@b.png' -L -k`,
    );
  });
});

describe('inherited auth', () => {
  it('is used by requests set to inherit', () => {
    const bearer = createAuth({ type: 'bearer', token: '{{t}}' });
    const draft = createRequest({ url: 'https://x.test', auth: { type: 'inherit' } });
    assert.equal(draft.auth.type, 'inherit');
    assert.deepEqual(toSendRequest(draft, { t: 'abc' }, bearer).headers, [{ name: 'Authorization', value: 'Bearer abc' }]);
    assert.deepEqual(toSendRequest(draft).headers, []);
    assert.equal(withInheritedAuth(createRequest({ auth: { type: 'basic' } }), bearer).auth.type, 'basic');
  });
});

describe('parsePostman', () => {
  const collection = {
    info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
    variable: [{ key: 'base', value: 'https://shop.test' }],
    item: [
      {
        name: 'Products',
        item: [
          {
            name: 'List',
            request: {
              method: 'GET',
              header: [{ key: 'Accept', value: 'application/json' }, { key: 'X-Off', value: '1', disabled: true }],
              url: { raw: '{{base}}/products?page=1', query: [{ key: 'page', value: '1' }, { key: 'debug', value: 'true', disabled: true }] },
            },
          },
          {
            name: 'Create',
            event: [{ listen: 'test', script: { exec: ['pm.test("ok", () => {});'] } }],
            request: {
              method: 'POST',
              auth: { type: 'noauth' },
              body: { mode: 'raw', raw: '{"a":1}', options: { raw: { language: 'json' } } },
              url: '{{base}}/products',
            },
          },
        ],
      },
      {
        name: 'Login',
        request: {
          method: 'POST',
          auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-Key' }, { key: 'value', value: 'k1' }] },
          body: { mode: 'urlencoded', urlencoded: [{ key: 'user', value: 'ada' }] },
          url: { protocol: 'https', host: ['shop', 'test'], path: ['login'] },
        },
      },
    ],
  };

  it('reads folders, requests, bodies and inherited auth', () => {
    const result = parsePostman(JSON.stringify(collection));
    assert.equal(result.kind, 'collection');
    if (result.kind !== 'collection') return;
    assert.equal(result.name, 'Shop');
    assert.equal(result.requests, 3);
    assert.equal(result.folders, 1);
    assert.deepEqual(result.variables, [{ name: 'base', value: 'https://shop.test', enabled: true, secret: false }]);
    assert.deepEqual(result.warnings, ["Test scripts were left out (checks are set in each request's Tests tab)."]);

    const [products, login] = result.items;
    assert.deepEqual(result.auth, { ...NO_AUTH, type: 'bearer', token: '{{token}}' });
    assert.equal(products.auth, undefined);
    const list = createRequest(products.children?.[0].request);
    assert.deepEqual(rows(list.params), [['page', '1', true], ['debug', 'true', false]]);
    assert.deepEqual(rows(list.headers), [['Accept', 'application/json', true], ['X-Off', '1', false]]);
    assert.equal(list.auth.type, 'inherit');

    const create = createRequest(products.children?.[1].request);
    assert.equal(create.bodyMode, 'json');
    assert.equal(create.auth.type, 'none');

    const loginRequest = createRequest(login.request);
    assert.equal(loginRequest.url, 'https://shop.test/login');
    assert.equal(loginRequest.bodyMode, 'form');
    assert.deepEqual(rows(loginRequest.headers), []);
    assert.deepEqual(
      [loginRequest.auth.type, loginRequest.auth.keyName, loginRequest.auth.keyValue, loginRequest.auth.keyIn],
      ['apikey', 'X-Key', 'k1', 'header'],
    );
  });

  it('reads environments and rejects other files', () => {
    const env = parsePostman(
      JSON.stringify({
        name: 'Prod',
        _postman_variable_scope: 'environment',
        values: [{ key: 'token', value: 't', type: 'secret', enabled: true }, { key: 'off', value: 'x', enabled: false }],
      }),
    );
    assert.deepEqual(env, {
      kind: 'environment',
      name: 'Prod',
      variables: [
        { name: 'token', value: 't', enabled: true, secret: true },
        { name: 'off', value: 'x', enabled: false, secret: false },
      ],
      warnings: [],
    });
    assert.throws(() => parsePostman('{'), /not valid JSON/);
    assert.throws(() => parsePostman('{"requests":[]}'), /v1/);
    assert.throws(() => parsePostman('{"a":1}'), /not a Postman/);
  });

  it('reads form-data bodies with files', () => {
    const result = parsePostman(
      JSON.stringify({
        info: { name: 'Up', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
        item: [
          {
            name: 'Upload',
            request: {
              method: 'POST',
              url: 'https://x.test/up',
              body: {
                mode: 'formdata',
                formdata: [
                  { key: 'title', value: 'Hi', type: 'text' },
                  { key: 'doc', type: 'file', src: '/home/ada/a.pdf' },
                  { key: 'lost', type: 'file' },
                ],
              },
            },
          },
        ],
      }),
    );
    assert.equal(result.kind, 'collection');
    if (result.kind !== 'collection') return;
    const request = createRequest(result.items[0].request);
    assert.equal(request.bodyMode, 'multipart');
    assert.deepEqual(
      request.multipart.map((row) => [row.kind, row.name, row.value, row.file?.path ?? null]),
      [
        ['text', 'title', 'Hi', null],
        ['file', 'doc', '', '/home/ada/a.pdf'],
        ['file', 'lost', '', null],
      ],
    );
    assert.deepEqual(result.warnings, ['Choose the files again for "Upload" (the export has no file path).']);
  });
});
