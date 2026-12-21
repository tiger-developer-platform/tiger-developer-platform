import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createData, MAX_DATA_ROWS } from '@tiger-developer-platform/http-engine/scenario-data';

import { parseDataFile } from './scenario-data.ts';

describe('parseDataFile', () => {
  it('reads CSV with quotes, a detected delimiter and a BOM', () => {
    const data = parseDataFile('users.csv', '\uFEFFemail;name\na@x.com;"Ada; L"\n\nb@x.com;Bob\n');
    assert.deepEqual(data.columns, ['email', 'name']);
    assert.deepEqual(data.rows, [
      { email: 'a@x.com', name: 'Ada; L' },
      { email: 'b@x.com', name: 'Bob' },
    ]);
  });

  it('reads JSON arrays of objects, keeping other values as JSON', () => {
    const data = parseDataFile('d.json', '[{"id": 1, "tags": ["a"]}, {"id": 2, "name": null, "extra": "x"}]');
    assert.deepEqual(data.columns, ['id', 'tags', 'name', 'extra']);
    assert.deepEqual(data.rows[0], { id: '1', tags: '["a"]' });
    assert.deepEqual(data.rows[1], { id: '2', name: '', extra: 'x' });
  });

  it('rejects files it cannot use', () => {
    assert.throws(() => parseDataFile('d.json', '{"a": 1}'), /array of objects/);
    assert.throws(() => parseDataFile('d.csv', 'a,a\n1,2'), /appears twice/);
    assert.throws(() => parseDataFile('d.csv', 'a,b\n'), /no data rows/);
    const many = `id\n${Array.from({ length: MAX_DATA_ROWS + 1 }, (_, index) => index).join('\n')}`;
    assert.throws(() => parseDataFile('d.csv', many), /at most/);
  });
});

describe('createData', () => {
  it('keeps stored rows to their columns and drops broken data', () => {
    assert.deepEqual(createData({ fileName: 'f', columns: ['a'], rows: [{ a: '1', b: '2' }, { a: 3 }] })?.rows, [{ a: '1' }, { a: '' }]);
    assert.equal(createData({ columns: [], rows: [] }), null);
    assert.equal(createData('x'), null);
  });
});
