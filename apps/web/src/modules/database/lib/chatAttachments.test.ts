import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionProfile } from '@tiger-developer-platform/contracts';

import { failedQueryAttachment, queryAttachment, schemaAttachment } from './chatAttachments.ts';

const connection = { id: 'c1', name: 'Shop production', type: 'postgresql', host: 'db.internal' } as unknown as ConnectionProfile;
const column = (name: string, patch: object = {}) => ({ name, dataType: 'integer', nullable: true, isPrimaryKey: false, ...patch });

test('the structure of tables is written without data or the connection', () => {
  const attachment = schemaAttachment(
    connection,
    'public',
    'orders',
    [
      {
        name: 'orders',
        type: 'table',
        columns: [column('id', { nullable: false, isPrimaryKey: true }), column('customer_id', { nullable: false, defaultValue: '0', comment: 'who\nbought' })],
        indexes: [
          { name: 'orders_pkey', columns: ['id'], unique: true, primary: true },
          { name: 'by_customer', columns: ['customer_id'], unique: false, primary: false },
        ],
      },
    ],
    [{ name: 'fk', table: 'orders', columns: ['customer_id'], referencedSchema: 'public', referencedTable: 'customers', referencedColumns: ['id'] }],
  );
  assert.equal(
    attachment.text,
    [
      'Database: PostgreSQL',
      'Schema: public',
      'Structure only, no data.',
      '',
      'table orders',
      '  id integer PRIMARY KEY',
      '  customer_id integer NOT NULL DEFAULT 0 -- who bought',
      '  FOREIGN KEY (customer_id) -> customers (id)',
      '  INDEX by_customer (customer_id)',
    ].join('\n'),
  );
  assert.doesNotMatch(attachment.text, /internal|production/);
  assert.deepEqual([attachment.connectionId, attachment.databaseType, attachment.schema], ['c1', 'postgresql', 'public']);
});

test('a schema that is too large names the tables left out', () => {
  const tables = Array.from({ length: 400 }, (_, index) => ({ name: `t${index}`, type: 'table' as const, columns: Array.from({ length: 40 }, (_, item) => column(`column_${item}`)), indexes: null }));
  const { text } = schemaAttachment(connection, 'public', 'x', tables, []);
  assert.ok(text.length < 160_000);
  assert.match(text, /more tables are left out: t\d+/);
});

test('a query goes with its error only while it is the query that failed', () => {
  const tab = { title: 'Query 1', sql: 'SELECT 1;\nSELEC 2', schema: null, error: 'syntax error', lastRunSql: 'SELEC 2', plan: null };
  assert.equal(queryAttachment(tab, connection).text, 'Database: PostgreSQL\n\nSELECT 1;\nSELEC 2\n\nError of the last run:\nsyntax error');
  assert.equal(queryAttachment({ ...tab, sql: 'SELECT 2' }, null).text, 'SELECT 2');
  // Asked about the failure, the query is sent as it was run.
  assert.equal(failedQueryAttachment({ ...tab, sql: 'SELECT 2' }, null).text, 'SELEC 2\n\nError of the last run:\nsyntax error');
});
