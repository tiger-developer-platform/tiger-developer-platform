import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { conditionHolds, createCondition, createRetry, describeCondition } from './scenario-flow.ts';

describe('conditionHolds', () => {
  const variables = { id: '7', empty: '', status: 'done', limit: '10' };
  const holds = (variable: string, operator: string, value = '') =>
    conditionHolds(createCondition({ variable, operator, value }), variables);

  it('tests whether a variable is set', () => {
    assert.equal(holds('id', 'isSet'), true);
    assert.equal(holds('empty', 'isSet'), false);
    assert.equal(holds('missing', 'isSet'), false);
    assert.equal(holds('missing', 'isEmpty'), true);
  });

  it('compares numbers as numbers and resolves {{variables}} in the value', () => {
    assert.equal(holds('id', 'equals', '7.0'), true);
    assert.equal(holds('status', 'notEquals', 'done'), false);
    assert.equal(holds('id', 'lessThan', '{{limit}}'), true);
    assert.equal(holds('status', 'greaterThan', '1'), false);
    assert.equal(holds('status', 'contains', 'on'), true);
  });

  it('always holds without a variable', () => {
    assert.equal(conditionHolds(null, variables), true);
    assert.equal(conditionHolds(createCondition({ variable: ' ', operator: 'isSet' }), variables), true);
  });
});

describe('stored flow settings', () => {
  it('fills defaults and clamps', () => {
    assert.equal(createCondition('x'), null);
    assert.equal(createCondition({ variable: 'a', operator: 'nope' })?.operator, 'isSet');
    assert.deepEqual(createRetry({ attempts: 500, intervalMs: -1 }, 1000), { attempts: 100, intervalMs: 0 });
    assert.equal(describeCondition({ variable: 'status', operator: 'equals', value: 'done' }), '{{status}} equals done');
  });
});
