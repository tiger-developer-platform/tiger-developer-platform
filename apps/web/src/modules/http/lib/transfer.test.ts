import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollection, HttpCollectionNode, HttpEnvironment } from '@tiger-developer-platform/contracts';

import { createRequest, keyValue, NO_AUTH } from '@tiger-developer-platform/http-engine/request';
import { extractRow, testRow } from '@tiger-developer-platform/http-engine/tests';
import {
  exportFile,
  exportNative,
  folderAsCollection,
  HTTP_FILE_FORMAT,
  HTTP_FILE_VERSION,
  isNativeFile,
  parseNative,
  postmanSupports,
  type ExportTarget,
} from './transfer.ts';

const collection: HttpCollection = {
  id: 'c1',
  name: 'Shop API',
  variables: [
    { id: 'v1', name: 'base', value: 'https://shop.test', enabled: true, secret: false },
    { id: 'v2', name: 'apiKey', value: 'sk-live-123', enabled: true, secret: true },
  ],
  auth: { ...NO_AUTH, type: 'bearer', token: 'collection-token' },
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

const request = createRequest({
  method: 'POST',
  url: '{{base}}/graphql',
  headers: [keyValue('X-Trace', 'abc')],
  bodyMode: 'graphql',
  graphql: { query: 'query { me { id } }', variables: '{}' },
  auth: { ...NO_AUTH, type: 'oauth2', grantType: 'device_code', clientId: 'cli', clientSecret: 'shh', tokenUrl: 'https://id.test/token' },
  options: { followRedirects: false, timeoutSeconds: 90, insecure: true },
  tests: [testRow({ id: 't1', source: 'status', operator: 'equals', expected: '200' })],
  extracts: [extractRow({ id: 'e1', variable: 'userId', source: 'json', path: 'data.me.id' })],
});

const nodes: HttpCollectionNode[] = [
  node({ id: 'f1', kind: 'folder', name: 'Orders', position: 1, auth: { ...NO_AUTH, type: 'basic', username: 'admin', password: 'hunter2' } }),
  node({ id: 'f2', kind: 'folder', name: 'Archive', parentId: 'f1' }),
  node({ id: 'r1', kind: 'request', name: 'Me', parentId: 'f2', request: request as unknown as Record<string, unknown> }),
  node({ id: 'r2', kind: 'request', name: 'Health', position: 2, request: createRequest({ url: '{{base}}/health' }) as unknown as Record<string, unknown> }),
];

const environment: HttpEnvironment = {
  id: 'e1',
  name: 'Staging',
  position: 0,
  variables: [
    { id: 'x1', name: 'base', value: 'https://staging.test', enabled: true, secret: false },
    { id: 'x2', name: 'password', value: 'p4ss', enabled: false, secret: true },
  ],
};

const fileOf = (json: string) => JSON.parse(json) as Record<string, unknown>;

describe('native HTTP file', () => {
  it('writes the format, version and every field of a request', () => {
    const result = exportNative({ kind: 'collection', collection, nodes }, { includeSecrets: true }, new Date('2026-12-20T10:00:00Z'));
    const file = fileOf(result.json);
    assert.equal(file.format, HTTP_FILE_FORMAT);
    assert.equal(file.version, HTTP_FILE_VERSION);
    assert.equal(file.exportedAt, '2026-12-20T10:00:00.000Z');
    assert.equal(file.secretsIncluded, true);
    assert.equal(result.fileName, 'Shop API.tdp-http.json');
    assert.deepEqual(result.warnings, []);

    const parsed = parseNative(file);
    assert.equal(parsed.collections.length, 1);
    assert.equal(parsed.requests, 2);
    assert.equal(parsed.folders, 2);
    assert.deepEqual(parsed.warnings, []);
    const [orders, health] = parsed.collections[0].items;
    assert.equal(orders.name, 'Orders');
    assert.equal(health.name, 'Health');
    const me = orders.children?.[0].children?.[0];
    // Lossless: the request comes back exactly as it was saved.
    assert.deepEqual(me?.request, request);
    assert.equal((orders.auth as { password?: string }).password, 'hunter2');
    assert.equal(parsed.collections[0].auth?.token, 'collection-token');
    assert.deepEqual(parsed.collections[0].variables[1], { name: 'apiKey', value: 'sk-live-123', enabled: true, secret: true });
  });

  it('leaves secrets out unless asked for, and says so on import', () => {
    const file = fileOf(exportNative({ kind: 'collection', collection, nodes }, { includeSecrets: false }).json);
    const parsed = parseNative(file);
    const items = parsed.collections[0].items;
    const me = items[0].children?.[0].children?.[0].request as unknown as typeof request;
    assert.equal(me.auth.clientSecret, '');
    assert.equal(me.auth.clientId, 'cli');
    assert.equal((items[0].auth as { password?: string }).password, '');
    assert.equal(parsed.collections[0].auth?.token, '');
    assert.equal(parsed.collections[0].variables[1].value, '');
    assert.equal(parsed.warnings.length, 1);
    assert.match(parsed.warnings[0], /left out/);
  });

  it('exports a folder as a collection with the auth its requests inherit', () => {
    const folder = folderAsCollection(collection, nodes[0], nodes);
    assert.equal(folder.collection.name, 'Orders');
    assert.equal((folder.collection.auth as { type?: string }).type, 'basic');
    assert.deepEqual(
      folder.nodes.map((item) => [item.id, item.parentId]),
      [
        ['f2', null],
        ['r1', 'f2'],
      ],
    );
    // A folder without auth inherits from above.
    const inner = folderAsCollection(collection, nodes[1], nodes);
    assert.equal((inner.collection.auth as { type?: string }).type, 'basic');
  });

  it('exports everything with environments, natively only', () => {
    const target: ExportTarget = { kind: 'all', collections: [collection], nodes, environments: [environment] };
    const result = exportNative(target, { includeSecrets: false }, new Date('2026-12-20T10:00:00Z'));
    assert.equal(result.fileName, 'HTTP 2026-12-20.tdp-http.json');
    const parsed = parseNative(fileOf(result.json));
    assert.equal(parsed.collections.length, 1);
    assert.deepEqual(parsed.environments, [
      {
        name: 'Staging',
        variables: [
          { name: 'base', value: 'https://staging.test', enabled: true, secret: false },
          { name: 'password', value: '', enabled: false, secret: true },
        ],
      },
    ]);
    assert.equal(postmanSupports(target), false);
    assert.throws(() => exportFile(target, 'postman', { includeSecrets: false }));
  });

  it('still saves Postman files', () => {
    const result = exportFile({ kind: 'folder', collection, folder: nodes[0], nodes }, 'postman', { includeSecrets: false });
    assert.equal(result.fileName, 'Orders.postman_collection.json');
    assert.equal(isNativeFile(fileOf(result.json)), false);
  });

  it('refuses other files and newer versions', () => {
    assert.throws(() => parseNative({ info: { name: 'Postman' } }), /not a Tiger Developer Platform/);
    assert.throws(() => parseNative({ format: HTTP_FILE_FORMAT, version: HTTP_FILE_VERSION + 1, collections: [] }), /newer version/);
    assert.throws(() => parseNative({ format: HTTP_FILE_FORMAT, version: 1, collections: [], environments: [] }), /no collections/);
  });
});

describe('files from before the rename', () => {
  it('still imports Tiger Database Studio HTTP files', () => {
    const file = fileOf(exportNative({ kind: 'environment', environment }, { includeSecrets: true }).json);
    const parsed = parseNative({ ...file, format: 'tiger-database-studio.http' });
    assert.equal(parsed.environments[0].name, 'Staging');
  });
});
