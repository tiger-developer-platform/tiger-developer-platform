import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollection, HttpCollectionNode, HttpEnvironment } from '@tiger-developer-platform/contracts';

import { parsePostman } from './postman.ts';
import { exportPostmanCollection, exportPostmanEnvironment } from './postman-export.ts';
import { createRequest, DEFAULT_REQUEST_OPTIONS, keyValue, multipartRow, NO_AUTH } from '@tiger-developer-platform/http-engine/request';

const collection: HttpCollection = {
  id: 'c1',
  name: 'Shop API / v2',
  variables: [
    { id: 'v1', name: 'base', value: 'https://shop.test', enabled: true, secret: false },
    { id: 'v2', name: 'apiKey', value: 'sk-live-123', enabled: true, secret: true },
  ],
  auth: { ...NO_AUTH, type: 'bearer', token: '{{token}}' },
  script: '',
  position: 0,
  createdAt: '',
  updatedAt: '',
};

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

const nodes: HttpCollectionNode[] = [
  node({ id: 'f1', kind: 'folder', name: 'Orders', position: 1, auth: { ...NO_AUTH, type: 'basic', username: 'admin', password: 'hunter2' } }),
  node({
    id: 'r1',
    kind: 'request',
    name: 'Create order',
    parentId: 'f1',
    request: createRequest({
      method: 'POST',
      url: '{{base}}/orders?draft=true',
      params: [keyValue('draft', 'true'), keyValue('debug', '1', false)],
      headers: [keyValue('X-Trace', 'abc')],
      bodyMode: 'json',
      body: '{"sku":"A1"}',
      auth: { ...NO_AUTH, type: 'inherit' },
      options: { followRedirects: false, timeoutSeconds: 30, insecure: true },
    }) as unknown as Record<string, unknown>,
  }),
  node({
    id: 'r2',
    kind: 'request',
    name: 'Upload',
    position: 2,
    request: createRequest({
      method: 'PUT',
      url: 'https://files.test:8443/upload',
      bodyMode: 'multipart',
      multipart: [
        multipartRow('note', 'hello'),
        { ...multipartRow('file', '', { fileName: 'a.png', size: 3, contentType: 'image/png', path: 'C:\\files\\a.png' }), kind: 'file' },
      ],
      auth: { ...NO_AUTH, type: 'apikey', keyName: 'X-Key', keyValue: 'secret-key', keyIn: 'query' },
    }) as unknown as Record<string, unknown>,
  }),
  node({
    id: 'r3',
    kind: 'request',
    name: 'Token',
    position: 3,
    request: createRequest({
      method: 'GET',
      url: '{{base}}/me',
      auth: {
        ...NO_AUTH,
        type: 'oauth2',
        grantType: 'authorization_code',
        authUrl: 'https://id.test/authorize',
        tokenUrl: 'https://id.test/token',
        clientId: 'app',
        clientSecret: 'shh',
        scope: 'openid',
        usePkce: true,
      },
    }) as unknown as Record<string, unknown>,
  }),
];

describe('Postman export', () => {
  it('writes a v2.1 collection that the importer reads back', () => {
    const result = exportPostmanCollection(collection, nodes, { includeSecrets: true });
    assert.equal(result.fileName, 'Shop API _ v2.postman_collection.json');
    const data = JSON.parse(result.json);
    assert.equal(data.info.schema, 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
    assert.deepEqual(
      data.item.map((item: { name: string }) => item.name),
      ['Orders', 'Upload', 'Token'],
    );
    const create = data.item[0].item[0];
    assert.deepEqual(create.request.url.host, ['{{base}}']);
    assert.deepEqual(create.request.url.path, ['orders']);
    assert.deepEqual(create.protocolProfileBehavior, { followRedirects: false, strictSSL: false });
    assert.equal(create.request.auth, undefined);
    assert.equal(data.item[1].request.url.port, '8443');

    const back = parsePostman(result.json);
    assert.equal(back.kind, 'collection');
    if (back.kind !== 'collection') return;
    assert.equal(back.name, 'Shop API / v2');
    assert.deepEqual(back.variables, [
      { name: 'base', value: 'https://shop.test', enabled: true, secret: false },
      { name: 'apiKey', value: 'sk-live-123', enabled: true, secret: true },
    ]);
    assert.equal(back.auth?.type, 'bearer');
    assert.equal(back.auth?.token, '{{token}}');

    const [folder, upload, token] = back.items;
    assert.equal(folder.kind, 'folder');
    assert.deepEqual({ type: folder.auth?.type, username: folder.auth?.username, password: folder.auth?.password }, {
      type: 'basic',
      username: 'admin',
      password: 'hunter2',
    });
    const order = createRequest(folder.children?.[0].request);
    assert.equal(order.method, 'POST');
    assert.equal(order.url, '{{base}}/orders?draft=true');
    assert.deepEqual(
      order.params.map((row) => [row.name, row.value, row.enabled]),
      [
        ['draft', 'true', true],
        ['debug', '1', false],
      ],
    );
    assert.deepEqual(order.headers.map((row) => row.name), ['X-Trace']);
    assert.equal(order.bodyMode, 'json');
    assert.equal(order.body, '{"sku":"A1"}');
    assert.equal(order.auth.type, 'inherit');
    assert.deepEqual(order.options, { ...DEFAULT_REQUEST_OPTIONS, followRedirects: false, timeoutSeconds: 30, insecure: true });

    const files = createRequest(upload.request);
    assert.equal(files.bodyMode, 'multipart');
    assert.deepEqual(
      files.multipart.map((row) => [row.kind, row.name, row.value, row.file?.path ?? null]),
      [
        ['text', 'note', 'hello', null],
        ['file', 'file', '', 'C:\\files\\a.png'],
      ],
    );
    assert.deepEqual([files.auth.type, files.auth.keyName, files.auth.keyValue, files.auth.keyIn], ['apikey', 'X-Key', 'secret-key', 'query']);

    const oauth = createRequest(token.request).auth;
    assert.deepEqual(
      [oauth.type, oauth.grantType, oauth.authUrl, oauth.tokenUrl, oauth.clientId, oauth.clientSecret, oauth.scope, oauth.usePkce],
      ['oauth2', 'authorization_code', 'https://id.test/authorize', 'https://id.test/token', 'app', 'shh', 'openid', true],
    );
    assert.deepEqual(back.warnings, []);
  });

  it('keeps the device code grant for an import back into this app', () => {
    const device = node({
      id: 'r4',
      kind: 'request',
      name: 'Device',
      request: createRequest({
        url: 'https://api.test/me',
        auth: { ...NO_AUTH, type: 'oauth2', grantType: 'device_code', authUrl: 'https://id.test/device', tokenUrl: 'https://id.test/token', clientId: 'tv' },
      }) as unknown as Record<string, unknown>,
    });
    const back = parsePostman(exportPostmanCollection(collection, [device], { includeSecrets: false }).json);
    assert.equal(back.kind, 'collection');
    if (back.kind !== 'collection') return;
    const auth = createRequest(back.items[0].request).auth;
    assert.equal(auth.grantType, 'device_code');
    assert.equal(auth.authUrl, 'https://id.test/device');
    assert.equal(auth.clientId, 'tv');
  });

  it('leaves secrets out unless asked to', () => {
    const result = exportPostmanCollection(collection, nodes, { includeSecrets: false });
    for (const secret of ['sk-live-123', 'hunter2', 'secret-key', 'shh']) assert.ok(!result.json.includes(secret), secret);
    // Variable references are not secrets.
    assert.ok(result.json.includes('{{token}}'));
    const back = parsePostman(result.json);
    assert.ok(back.kind === 'collection' && back.variables[1].secret && back.variables[1].value === '');
  });

  it('warns about what Postman cannot hold', () => {
    const browserFile = node({
      id: 'r9',
      kind: 'request',
      name: 'Browser upload',
      request: createRequest({
        method: 'POST',
        url: 'https://x.test',
        bodyMode: 'multipart',
        multipart: [{ ...multipartRow('f', '', { fileName: 'b.txt', size: 1, contentType: 'text/plain', path: null }), kind: 'file' }],
        options: { followRedirects: true, timeoutSeconds: 90, insecure: false },
      }) as unknown as Record<string, unknown>,
    });
    const result = exportPostmanCollection(collection, [browserFile], { includeSecrets: false });
    assert.equal(result.warnings.length, 2);
  });

  it('writes environments', () => {
    const environment: HttpEnvironment = {
      id: 'e1',
      name: 'Staging',
      position: 0,
      variables: [
        { id: 'a', name: 'base', value: 'https://staging.test', enabled: true, secret: false },
        { id: 'b', name: 'token', value: 'abc', enabled: false, secret: true },
      ],
    };
    const result = exportPostmanEnvironment(environment, { includeSecrets: true });
    assert.equal(result.fileName, 'Staging.postman_environment.json');
    const back = parsePostman(result.json);
    assert.deepEqual(back, {
      kind: 'environment',
      name: 'Staging',
      variables: [
        { name: 'base', value: 'https://staging.test', enabled: true, secret: false },
        { name: 'token', value: 'abc', enabled: false, secret: true },
      ],
      warnings: [],
    });
    assert.ok(!exportPostmanEnvironment(environment, { includeSecrets: false }).json.includes('"abc"'));
  });
});
