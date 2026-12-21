import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { variableAt, variableSources, variableSpans } from './variable-sources.ts';

const variable = (name: string, value: string, enabled = true, secret = false) => ({ name, value, enabled, secret });

describe('variableSources', () => {
  it('takes collection values and lets the environment win', () => {
    const sources = variableSources(
      [variable('base_url', 'https://col.example.com'), variable('token', 't1')],
      [variable('base_url', 'http://localhost:3000'), variable('key', 'k', true, true)],
    );
    assert.deepEqual(sources.base_url, { value: 'http://localhost:3000', secret: false, origin: 'environment', overrides: true });
    assert.deepEqual(sources.token, { value: 't1', secret: false, origin: 'collection', overrides: false });
    assert.deepEqual(sources.key, { value: 'k', secret: true, origin: 'environment', overrides: false });
  });

  it('skips disabled and unnamed variables', () => {
    const sources = variableSources([variable('off', 'x', false), variable('  ', 'y')], null);
    assert.deepEqual(sources, {});
  });

  it('trims names', () => {
    assert.equal(variableSources(null, [variable(' host ', 'h')]).host.value, 'h');
  });
});

describe('variableAt', () => {
  const url = '{{base_url}}/users/{{ id }}?q=1';

  it('lists the references with their positions', () => {
    assert.deepEqual(variableSpans(url), [
      { name: 'base_url', start: 0, end: 12 },
      { name: 'id', start: 19, end: 27 },
    ]);
  });

  it('finds the reference under an index', () => {
    assert.equal(variableAt(url, 0)?.name, 'base_url');
    assert.equal(variableAt(url, 11)?.name, 'base_url');
    assert.equal(variableAt(url, 12), null);
    assert.equal(variableAt(url, 22)?.name, 'id');
    assert.equal(variableAt(url, 30), null);
  });
});
