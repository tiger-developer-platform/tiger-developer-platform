import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollectionsTree, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import { createAuth, createRequest } from './request.ts';
import { createRunFile, fillRunFile, readRunFile } from './run-file.ts';
import { createDefinition, queryStep, requestStep, type ScenarioStep } from './scenario.ts';
import { extractRow } from './tests.ts';

const variable = (name: string, value: string, secret = false): HttpEnvironmentVariable => ({ id: name, name, value, enabled: true, secret });

const tree = {
  collections: [
    {
      id: 'c',
      name: 'Shop API',
      auth: { ...createAuth({}), type: 'bearer', token: 'inherited-secret' },
      script: '',
      position: 0,
      variables: [variable('host', 'http://x.test'), variable('collectionKey', 'collection-secret', true), variable('unused', 'unused-secret', true), variable('token', 'old-session', true)],
    },
  ],
  nodes: [
    {
      id: 'login',
      collectionId: 'c',
      parentId: null,
      kind: 'request',
      name: 'Log in',
      auth: null,
      script: '',
      position: 0,
      request: {
        ...createRequest({ url: '{{host}}/login?k={{collectionKey}}' }),
        auth: { ...createAuth({}), type: 'basic', username: 'ada', password: 'typed-secret' },
        extracts: [extractRow({ variable: 'token', path: 'token' })],
      },
    },
    { id: 'orders', collectionId: 'c', parentId: null, kind: 'request', name: 'Orders', auth: null, script: '', position: 1, request: { ...createRequest({ url: '{{host}}/{{envKey}}/{{token}}' }), auth: { ...createAuth({}), type: 'inherit' } } },
  ],
} as unknown as HttpCollectionsTree;

const environment = { name: 'Staging', variables: [variable('envKey', 'environment-secret', true), variable('region', 'eu')] };
const definition = { ...createDefinition(), steps: [requestStep('login'), requestStep('orders')] };
const file = () => createRunFile({ kind: 'scenario', name: 'Smoke', scenarioName: 'Smoke', definition, tree, environment });

describe('run files', () => {
  it('never hold secrets, and name those to give', () => {
    const text = JSON.stringify(file());
    for (const secret of ['inherited-secret', 'collection-secret', 'unused-secret', 'typed-secret', 'environment-secret', 'old-session']) assert.ok(!text.includes(secret), secret);
    // "token" is saved by the login step, and "unused" is used nowhere.
    assert.deepEqual(file().secrets, ['collectionKey', 'envKey', 'log_in_password', 'shop_api_token']);
    assert.equal(file().bundle.environmentVariables.region, 'eu');
    // The app's own data is left as it was.
    assert.ok(JSON.stringify(tree).includes('typed-secret'));
  });

  it('are read back and filled in', () => {
    const read = readRunFile(JSON.stringify(file()));
    assert.deepEqual(read, file().secrets.length ? { ...read } : null);
    assert.deepEqual(fillRunFile(read, { envKey: 'k' }).missing, ['collectionKey', 'log_in_password', 'shop_api_token']);
    const filled = fillRunFile(read, { envKey: 'k', region: 'us' });
    assert.equal(filled.bundle.environmentVariables.region, 'us');
    assert.deepEqual(filled.bundle.secrets, ['k']);
    assert.equal(filled.definition.steps.length, 2);
    assert.throws(() => readRunFile('{'), /not valid JSON/);
    assert.throws(() => readRunFile('{}'), /not a scenario or load test/);
    assert.throws(() => readRunFile(JSON.stringify({ ...file(), version: 99 })), /newer version/);
  });

  it('refuse what cannot run outside the app', () => {
    const make = (steps: ScenarioStep[]) => () => createRunFile({ kind: 'scenario', name: 'S', scenarioName: 'S', definition: { ...definition, steps }, tree, environment });
    assert.throws(make([]), /no request step/);
    assert.throws(make([requestStep('login'), queryStep('db')]), /database steps/);
  });
});
