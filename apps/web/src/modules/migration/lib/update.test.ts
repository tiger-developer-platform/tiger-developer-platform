import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { definitionOf, draftOf, newColumn, newUpdate, updateProblem, updateSentence } from './update.ts';

const column = (name: string, dataType: string, key = false) => ({ name, dataType, nullable: !key, hasDefault: false, key, generated: false, numbered: false });
const plan = {
  sourceColumns: [column('ID', 'NUMBER(19,0)'), column('TEMP_REF', 'NUMBER(18,0)')],
  targetColumns: [column('ID', 'NUMBER(19,0)', true), column('ENTRY_ID', 'NUMBER(19,0)'), column('TEMP_PARENT_REF', 'NUMBER(18,0)')],
};
const match = { ...newColumn(true), target: 'TEMP_PARENT_REF', source: 'TEMP_REF' };
const write = { ...newColumn(false), target: 'ENTRY_ID', source: 'ID' };
const draft = newUpdate({ source: 'ENTRY', target: 'SUBJECT', columns: [match, write] });

describe('update migration', () => {
  it('says what is missing', () => {
    const problem = (patch: Parameters<typeof newUpdate>[0]) => updateProblem({ ...draft, ...patch }, plan);
    assert.equal(problem({}), null);
    assert.match(problem({ columns: [write] })!, /find the rows/);
    assert.match(problem({ columns: [match] })!, /column to update/);
    assert.match(problem({ columns: [match, { ...write, source: null }] })!, /its new value/);
    assert.match(problem({ columns: [match, { ...write, source: 'GONE' }] })!, /GONE is not a column of the source/);
    assert.match(problem({ columns: [match, { ...write, target: 'TEMP_PARENT_REF' }] })!, /used twice/);
    assert.match(problem({ update: { ...draft.update, duplicates: 'highest' } })!, /decides between/);
    assert.equal(problem({ update: { ...draft.update, keepOld: true } }), null);
    assert.match(problem({ columns: [match, { ...write, target: 'ID' }], update: { ...draft.update, keepOld: true } })!, /primary key is changed/);
  });

  it('describes the update in a sentence', () => {
    assert.equal(updateSentence(draft), 'In the rows of SUBJECT where TEMP_PARENT_REF = ENTRY.TEMP_REF, ENTRY_ID becomes ENTRY.ID.');
    assert.equal(updateSentence(newUpdate()), 'In the rows of … where …, ….');
  });

  it('keeps the choices in a definition, with the types of the tables', () => {
    const side = { connectionId: 'a', schema: 'O' };
    const definition = definitionOf({ ...draft, update: { ...draft.update, duplicates: 'highest', orderBy: 'ID' } }, side, side, plan);
    assert.deepEqual(definition.tables[0].columns.map((item) => [item.sourceType, item.targetType, item.match]), [['NUMBER(18,0)', 'NUMBER(18,0)', true], ['NUMBER(19,0)', 'NUMBER(19,0)', false]]);
    assert.equal(definition.update?.orderType, 'NUMBER(19,0)');
    assert.equal(updateProblem(draftOf(definition), plan), null);
  });
});
