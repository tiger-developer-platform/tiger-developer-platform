import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ProgramMessage, ProgramOutput } from '@tiger-developer-platform/contracts';

import { causeOf, libraryNames, meaningOf, messagesText, pathText, unreadablePlaces, valueAt, withValue } from './programCall.ts';

const message = (id: string, type: ProgramMessage['type'], from: string | null = null): ProgramMessage => ({
  id, type, severity: 40, text: `Text of ${id}`, help: null, time: null, from, to: null,
});

describe('program call values', () => {
  it('sets nested values without changing the old ones', () => {
    const before = { a: '1', lines: [{ amount: '5' }] };
    const after = withValue(before, ['lines', 1, 'amount'], '7');
    assert.deepEqual(after, { a: '1', lines: [{ amount: '5' }, { amount: '7' }] });
    assert.deepEqual(before, { a: '1', lines: [{ amount: '5' }] });
    assert.equal(valueAt(after, ['lines', 1, 'amount']), '7');
    assert.equal(valueAt(after, ['none', 1, 'amount']), undefined);
  });

  it('names a place as the service does', () => {
    assert.equal(pathText(['order', 'lines', 1, 'amount']), 'order.lines[2].amount');
  });

  it('reads library names', () => {
    assert.deepEqual(libraryNames(' EMKLIBP, QGPL  QTEMP '), ['EMKLIBP', 'QGPL', 'QTEMP']);
    assert.deepEqual(libraryNames('  '), []);
  });
});

describe('program call errors', () => {
  it('finds the cause behind the messages that follow from it', () => {
    const jobLog = [message('CPC2206', 'completion'), message('MCH1202', 'escape', 'CTBW001J, statement 4200'), message('CPF9999', 'escape'), message('CEE9901', 'escape')];
    assert.equal(causeOf({ stage: 'program', messages: [message('CEE9901', 'escape')], jobLog })?.id, 'MCH1202');
    assert.equal(causeOf({ stage: 'program', messages: [message('CEE9901', 'escape')], jobLog: [] })?.id, 'CEE9901');
    assert.equal(causeOf({ stage: 'done', messages: [], jobLog }), null);
    assert.equal(causeOf({ stage: 'connect', messages: [], jobLog: [] }), null);
  });

  it('explains the inquiry form of RPG messages too', () => {
    assert.equal(meaningOf('RNQ0907'), meaningOf('RNX0907'));
    assert.equal(meaningOf('XYZ0001'), null);
  });

  it('writes messages as text', () => {
    assert.equal(messagesText([message('MCH1202', 'escape', 'CTBW001J, statement 4200')]), 'MCH1202 (escape, severity 40) Text of MCH1202\n  From: CTBW001J, statement 4200');
  });

  it('lists unreadable values of filled rows only', () => {
    const bad = { hex: '40 40', filler: 'blanks' as const };
    const outputs: ProgramOutput[] = [
      { name: 'total', label: 'packed(3,0)', kind: 'value', value: bad },
      {
        name: 'rows', label: 'struct', kind: 'table', count: 2, filled: 1, badValues: 1, unwrittenRows: 1,
        columns: [{ name: 'a', label: 'char(1)' }, { name: 'b', label: 'packed(3,0)' }],
        rows: [{ row: 1, empty: false, cells: ['x', bad] }, { row: 2, empty: true, cells: ['', bad] }],
      },
    ];
    assert.deepEqual(unreadablePlaces(outputs), ['total: 40 40', 'rows, row 1, b: 40 40']);
    assert.equal(unreadablePlaces(outputs, 1).length, 1);
  });
});
