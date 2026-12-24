import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fillQueryVariables, keptQuery, queryResponse, RESULT_ROW_LIMIT } from './scenario-query.ts';

const variables = { id: '42', email: "o'brien@x.com", code: '007', path: 'a\\b' };

describe('fillQueryVariables', () => {
  it('writes numbers as numbers and other values as escaped strings', () => {
    assert.equal(fillQueryVariables('SELECT * FROM t WHERE id = {{id}} AND email = {{ email }}', variables, 'postgresql'), "SELECT * FROM t WHERE id = 42 AND email = 'o''brien@x.com'");
    assert.equal(fillQueryVariables('SELECT {{code}}', variables, 'postgresql'), "SELECT '007'");
  });

  it('escapes values inside string literals without adding quotes', () => {
    assert.equal(fillQueryVariables("WHERE email LIKE '%{{email}}%' AND x = 'it''s {{id}}'", variables, 'postgresql'), "WHERE email LIKE '%o''brien@x.com%' AND x = 'it''s 42'");
    assert.equal(fillQueryVariables("WHERE p = '{{path}}'", variables, 'mysql'), "WHERE p = 'a\\\\b'");
  });

  it('leaves comments alone and quoted identifiers are not strings', () => {
    assert.equal(fillQueryVariables('SELECT "{{id}}" -- {{missing}}\n/* {{missing}} */ FROM t', variables, 'postgresql'), 'SELECT "42" -- {{missing}}\n/* {{missing}} */ FROM t');
  });

  it('makes built-in variables', () => {
    assert.match(fillQueryVariables('SELECT {{$guid}}, {{$randomInt}}', variables, 'sqlite'), /^SELECT '[0-9a-f-]{36}', \d+$/);
  });

  it('fails on unknown variables', () => {
    assert.throws(() => fillQueryVariables('SELECT {{nope}}', variables, 'sqlite'), /"nope" is not defined/);
  });

  it('writes JSON for MongoDB', () => {
    assert.equal(fillQueryVariables('db.users.find({ email: {{email}}, age: {{id}}, note: "x {{email}}" })', variables, 'mongodb'), 'db.users.find({ email: "o\'brien@x.com", age: 42, note: "x o\'brien@x.com" })');
  });
});

describe('query results', () => {
  const result = { columns: ['id'], rows: Array.from({ length: RESULT_ROW_LIMIT + 1 }, (_, id) => ({ id })), rowCount: RESULT_ROW_LIMIT + 1, durationMs: 3, truncated: false, statementCount: 1 };

  it('reads as a response with the rows as body and the count as status', () => {
    const response = queryResponse(result);
    assert.equal(response.status, RESULT_ROW_LIMIT + 1);
    assert.equal(JSON.parse(response.body).length, RESULT_ROW_LIMIT + 1);
  });

  it('keeps a limited number of rows', () => {
    const kept = keptQuery('Shop', 'SELECT 1', result);
    assert.equal(kept.rows.length, RESULT_ROW_LIMIT);
    assert.equal(kept.cut, true);
  });
});
