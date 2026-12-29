import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SHOWN_TABLES, targetChoices } from './target-tables.ts';

const names = (tables: string[] | null, typed: string) => targetChoices(tables, typed).map((choice) => `${choice.name}${choice.exists ? '' : ' (new)'}`);

describe('target tables', () => {
  it('lists every table until something is typed', () => {
    assert.deepEqual(names(['a', 'b'], ' '), ['a', 'b']);
  });

  it('puts the same name first, and offers the text as a new table last', () => {
    assert.deepEqual(names(['old_cust', 'customers', 'cust'], 'CUST'), ['cust', 'customers', 'old_cust', 'CUST (new)']);
    assert.deepEqual(names(['customers', 'cust'], 'cust'), ['cust', 'customers']);
    assert.deepEqual(names([], 'x'), ['x (new)']);
    assert.deepEqual(names(null, 'x'), ['x (new)']);
  });

  it('keeps the list short, and the new name on it', () => {
    const many = Array.from({ length: 500 }, (_, index) => `t${index}`);
    assert.equal(targetChoices(many, 't').length, SHOWN_TABLES + 1);
  });
});
