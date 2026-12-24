import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HttpCollectionsTree, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';
import { createRequest } from '@tiger-developer-platform/http-engine/request';
import { createDefinition, delayStep, queryStep, requestStep } from '@tiger-developer-platform/http-engine/scenario';

import { describeSteps } from './planSteps.ts';

const variable = (name: string, value: string, secret = false): HttpEnvironmentVariable => ({ id: name, name, value, enabled: true, secret });
const node = (id: string, request: object) => ({ id, collectionId: 'c', parentId: null, kind: 'request', name: id, auth: null, script: '', request: createRequest(request) });

const tree = {
  collections: [{ id: 'c', name: 'Shop', auth: null, script: '', variables: [variable('host', 'local.test'), variable('id', 'left by an earlier run'), variable('key', 'hunter2', true)] }],
  nodes: [
    node('login', { method: 'POST', url: 'http://{{host}}/login?key={{key}}', extracts: [{ id: 'e', enabled: true, variable: 'token', scope: 'environment', source: 'json', path: 'token' }] }),
    node('order', { url: 'http://{{host}}/orders/{{id}}/{{row}}', headers: [{ id: 'h', name: 'X-Trace', value: '{{$guid}} {{token}} {{nowhere}}', enabled: true }], preRequestScript: "tdp.variables.set('id', 1);" }),
  ],
} as unknown as HttpCollectionsTree;

const definition = (steps: unknown[], data: unknown = null) => createDefinition({ ...createDefinition(), steps, data });

describe('steps of a load test', () => {
  it('fills in what is known before the run and tells the rest apart', () => {
    const steps = describeSteps(
      definition([requestStep('login'), delayStep(5), requestStep('order')], { fileName: 'a.csv', columns: ['row'], rows: [{ row: '1' }] }),
      tree,
      { variables: [variable('host', 'staging.test')] },
    );
    assert.equal(steps[0].target, 'http://staging.test/login?key=••••••');
    assert.deepEqual(steps[0].saves, ['token']);
    assert.deepEqual([steps[1].name, steps[2].number, steps[2].location], ['Wait 5 ms', 3, 'Shop']);
    // The value a script sets wins over the stored one, which is from an earlier run.
    assert.equal(steps[2].target, 'http://staging.test/orders/{{id}}/{{row}}');
    assert.deepEqual(steps[2].uses.sort(), ['id', 'row', 'token']);
    assert.deepEqual(steps[2].missing, ['nowhere']);
  });

  it('does not count values of steps that are off or come later', () => {
    const steps = describeSteps(definition([requestStep('login', { enabled: false }), requestStep('order'), requestStep('login')]), tree, null);
    assert.deepEqual(steps[1].missing.sort(), ['nowhere', 'row', 'token']);
    assert.deepEqual(steps[0].facts, ['off']);
  });

  it('says why a step cannot run', () => {
    const steps = describeSteps(definition([requestStep('gone'), queryStep('', { query: "SELECT '{{host}}'" }), requestStep('login')]), tree, null);
    assert.match(steps[0].problem ?? '', /deleted/);
    assert.match(steps[1].problem ?? '', /connection/);
    assert.equal(steps[1].target, "SELECT 'local.test'");
    assert.equal(steps[2].problem, null);
  });
});
