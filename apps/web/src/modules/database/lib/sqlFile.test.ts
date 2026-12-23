import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { sqlFileName } from './sqlFile.ts';

describe('sqlFileName', () => {
  it('keeps extensions and adds .sql', () => {
    assert.equal(sqlFileName('query-1.sql'), 'query-1.sql');
    assert.equal(sqlFileName('Aylık rapor'), 'Aylık rapor.sql');
    assert.equal(sqlFileName('a/b:c'), 'a_b_c.sql');
  });
});
