import assert from 'node:assert/strict';
import { test } from 'node:test';

import { withSuggestion } from './sqlSuggestion.ts';

const put = (script: string, suggestion: string, type: 'postgresql' | 'mongodb' = 'postgresql') => withSuggestion(script, suggestion, type);

test('a new version replaces its statement and keeps the others', () => {
  const script = '-- Users\nSELECT * FROM users;\n\n-- Orders\nSELECT * FROM orders WHERE customer_id = 42;\n\nDELETE FROM logs;\n';
  assert.equal(
    put(script, 'SELECT id, total FROM orders WHERE customer_id = 42'),
    '-- Users\nSELECT * FROM users;\n\n-- Orders\nSELECT id, total FROM orders WHERE customer_id = 42;\n\nDELETE FROM logs;\n',
  );
});

test('a different statement is added, not put in place of one', () => {
  const query = 'SELECT * FROM orders WHERE customer_id = 42';
  assert.equal(put(query, 'CREATE INDEX orders_customer ON orders (customer_id);'), `${query};\n\nCREATE INDEX orders_customer ON orders (customer_id);`);
  assert.equal(
    put(query, '-- First the index\nCREATE INDEX orders_customer ON orders (customer_id);\nSELECT id FROM orders WHERE customer_id = 42;'),
    '-- First the index\nCREATE INDEX orders_customer ON orders (customer_id);\n\nSELECT id FROM orders WHERE customer_id = 42',
  );
  assert.equal(
    put(`${query};\nSELECT 1;`, 'SELECT id FROM orders WHERE customer_id = 42;\nCREATE INDEX a ON orders (customer_id);'),
    'SELECT id FROM orders WHERE customer_id = 42;\n\nCREATE INDEX a ON orders (customer_id);\nSELECT 1;',
  );
});

test('comments that are already there are not repeated, and a CTE replaces a SELECT', () => {
  assert.equal(put('-- Totals\nSELECT sum(total) FROM orders', '-- Totals\nWITH o AS (SELECT total FROM orders) SELECT sum(total) FROM o;'), '-- Totals\nWITH o AS (SELECT total FROM orders) SELECT sum(total) FROM o');
});

test('empty sides', () => {
  assert.equal(put('  ', 'SELECT 1;\n'), 'SELECT 1;');
  assert.equal(put('SELECT 1', '-- nothing'), 'SELECT 1');
});

test('MongoDB commands', () => {
  assert.equal(put('db.orders.find({ customer: 42 })', 'db.orders.find({ customer: 42 }, { total: 1 })', 'mongodb'), 'db.orders.find({ customer: 42 }, { total: 1 })');
  assert.equal(put('db.orders.find({ customer: 42 })', 'db.orders.createIndex({ customer: 1 })', 'mongodb'), 'db.orders.find({ customer: 42 })\n\ndb.orders.createIndex({ customer: 1 })');
});
