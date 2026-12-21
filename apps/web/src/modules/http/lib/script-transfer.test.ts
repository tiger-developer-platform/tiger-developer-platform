import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollection, HttpCollectionNode, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { parsePostman } from './postman.ts';
import { exportPostmanCollection } from './postman-export.ts';
import { createRequest } from '@tiger-developer-platform/http-engine/request';
import { runCollection, runOrder, type RunStep } from '@tiger-developer-platform/http-engine/runner';
import { runScripts, scriptRequestOf } from '@tiger-developer-platform/http-engine/script';
import { exportNative, folderAsCollection, parseNative } from './transfer.ts';

const collection: HttpCollection = {
  id: 'c1',
  name: 'API',
  variables: [],
  auth: null,
  script: "pm.environment.set('fromCollection', '1');",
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
  node({ id: 'f1', kind: 'folder', name: 'Users', script: "console.log('folder');" }),
  node({
    id: 'r1',
    kind: 'request',
    name: 'List',
    parentId: 'f1',
    request: createRequest({ url: 'https://api.test/users', preRequestScript: "pm.variables.set('page', 2);" }) as unknown as Record<string, unknown>,
  }),
];

describe('pre-request scripts in files', () => {
  it('go to Postman and back, with a warning on import', () => {
    const exported = JSON.parse(exportPostmanCollection(collection, nodes, { includeSecrets: false }).json);
    assert.deepEqual(exported.event, [{ listen: 'prerequest', script: { type: 'text/javascript', exec: ["pm.environment.set('fromCollection', '1');"] } }]);
    const back = parsePostman(JSON.stringify(exported));
    assert.equal(back.kind, 'collection');
    if (back.kind !== 'collection') return;
    assert.equal(back.script, collection.script);
    const [folder] = back.items;
    assert.equal(folder.script, "console.log('folder');");
    assert.equal((folder.children?.[0].request as { preRequestScript: string }).preRequestScript, "pm.variables.set('page', 2);");
    assert.match(back.warnings.join('\n'), /3 pre-request scripts were imported/);
  });

  it('warn on export to Postman when they use tdp or its crypto helpers', () => {
    const withTdp = { ...collection, script: "tdp.environment.set('sig', await tdp.crypto.hash('SHA-256', 'x'));" };
    const { warnings } = exportPostmanCollection(withTdp, [], { includeSecrets: false });
    assert.match(warnings.join('\n'), /replace tdp\. with pm\./);
    assert.match(warnings.join('\n'), /no crypto helpers/);
    assert.deepEqual(exportPostmanCollection(collection, [], { includeSecrets: false }).warnings, []);
  });

  it('go to the native file and back, with a warning on import', () => {
    const file = JSON.parse(exportNative({ kind: 'collection', collection, nodes }, { includeSecrets: false }).json);
    assert.equal(file.collections[0].script, collection.script);
    assert.equal(file.collections[0].items[0].script, "console.log('folder');");
    const back = parseNative(file);
    assert.equal(back.collections[0].script, collection.script);
    assert.equal(back.collections[0].items[0].script, "console.log('folder');");
    assert.match(back.warnings.join('\n'), /3 pre-request scripts are in this file/);
  });

  it('of the collection and folders above come along when a folder is exported alone', () => {
    const inner = node({ id: 'f2', kind: 'folder', name: 'Admins', parentId: 'f1', script: 'inner();' });
    const { collection: alone } = folderAsCollection(collection, inner, [...nodes, inner]);
    assert.equal(
      alone.script,
      `// Collection "API"\n${collection.script}\n\n// Folder "Users"\nconsole.log('folder');\n\n// Folder "Admins"\ninner();`,
    );
    assert.equal(folderAsCollection({ ...collection, script: '' }, inner, [inner]).collection.script, 'inner();');
  });
});

describe('pre-request scripts in a collection run', () => {
  const response = (status: number): HttpSendResponse => ({
    status,
    statusText: '',
    url: '',
    headers: [],
    contentType: 'application/json',
    body: '{"token":"t1"}',
    bodyEncoding: 'text',
    size: 0,
    truncated: false,
    headersMs: 1,
    totalMs: 1,
  });

  it('run before each request; what they set reaches the next requests and is saved', async () => {
    const items = runOrder(
      [
        node({
          id: 'a',
          kind: 'request',
          name: 'A',
          position: 0,
          request: createRequest({
            url: 'https://api.test/a',
            preRequestScript: "pm.environment.set('token', (await pm.sendRequest('https://api.test/login')).json().token);",
          }) as unknown as Record<string, unknown>,
        }),
        node({
          id: 'b',
          kind: 'request',
          name: 'B',
          position: 1,
          request: createRequest({
            url: 'https://api.test/b?t={{token}}',
            preRequestScript: "pm.request.headers.upsert({ key: 'X-Step', value: String(pm.info.iteration) }); pm.environment.unset('old');",
          }) as unknown as Record<string, unknown>,
        }),
        node({
          id: 'c',
          kind: 'request',
          name: 'C',
          position: 2,
          request: createRequest({ url: 'https://api.test/c', preRequestScript: 'throw new Error("no")' }) as unknown as Record<string, unknown>,
        }),
      ],
      'c1',
      null,
    );
    const sent: string[] = [];
    const steps: RunStep[] = [];
    let saved: unknown = null;
    await runCollection(
      items,
      { iterations: 1, delayMs: 0, stopOnFailure: false, signal: new AbortController().signal },
      {
        collectionVariables: {},
        environmentVariables: { old: 'x' },
        prepare: (item, variables) => ({
          method: item.request.method,
          url: item.request.url.replace('{{token}}', variables.token ?? '?'),
          headers: item.request.headers.map((row) => ({ name: row.name, value: row.value })),
          body: null,
          timeoutMs: 1000,
          followRedirects: true,
        }),
        preRequest: (item, variables, iteration, signal) =>
          runScripts(
            [{ source: 'Request', code: item.request.preRequestScript }],
            {
              variables,
              locals: {},
              request: scriptRequestOf(item.request),
              scopes: { environment: true, collection: true },
              environmentName: 'Dev',
              requestName: item.node.name,
              iteration,
            },
            {
              send: async (request) => {
                sent.push(request.url);
                return response(200);
              },
              signal,
            },
          ),
        send: async (request) => {
          sent.push(`${request.url} ${request.headers.map((header) => `${header.name}=${header.value}`).join(',')}`);
          return response(200);
        },
        onStep: (step) => steps.push(step),
        onVariables: (values) => {
          saved = values;
        },
      },
    );
    assert.deepEqual(sent, ['https://api.test/login', 'https://api.test/a ', 'https://api.test/b?t=t1 X-Step=1']);
    assert.deepEqual(saved, { collection: {}, environment: { token: 't1', old: null } });
    assert.equal(steps[2].error, 'Pre-request script failed: Request: Error: no (line 1)');
    assert.equal(steps[2].status, null);
  });
});
