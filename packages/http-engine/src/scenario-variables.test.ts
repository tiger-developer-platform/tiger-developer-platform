import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { keyValue } from './request.ts';
import { moveToCollection } from './scenario-variables.ts';
import { scriptVariableNames } from './script.ts';

const stored = (name: string, value: string, enabled = true) => ({ id: name, name, value, enabled, secret: false });

describe('moving scenario variables to a collection', () => {
  it('moves what the collection does not have', () => {
    const { collection, scenario, moved } = moveToCollection([keyValue('host', 'a.test'), keyValue('port', '80')], [stored('port', '80'), stored('x', '1')]);
    assert.deepEqual(collection.map((row) => [row.name, row.value]), [['port', '80'], ['x', '1'], ['host', 'a.test']]);
    assert.deepEqual(scenario, []);
    assert.equal(moved, 2);
  });

  it('keeps what must win in the scenario', () => {
    const rows = [keyValue('host', 'b.test'), keyValue('id', '{{$guid}}'), { ...keyValue('off', '1'), enabled: false }, keyValue('a{b', '1'), keyValue('old', '1')];
    const { collection, scenario, moved } = moveToCollection(rows, [stored('host', 'a.test'), stored('old', '1', false)]);
    assert.deepEqual(collection.map((row) => [row.name, row.value]), [['host', 'a.test'], ['old', '1'], ['id', '{{$guid}}']]);
    assert.deepEqual(scenario.map((row) => row.name), ['host', 'id', 'off', 'a{b', 'old']);
    assert.equal(moved, 1);
    // Nothing is left to move the second time.
    assert.equal(moveToCollection(scenario, collection).moved, 0);
  });
});

describe('variables set by scripts', () => {
  it('finds constant names and leaves comments out', () => {
    const code = `setVar('id', 1);\n// tdp.environment.set("name", value)\npm.variables.set("a", 2); tdp.collectionVariables.set(key, 3); tdp.request.headers.set('h', 1);`;
    assert.deepEqual([...scriptVariableNames([{ source: 'Request', code }])], ['id', 'a']);
  });
});
