import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { terminalKey } from './terminalKeys.ts';

const press = (code: string, held: string[] = [], key = code.replace(/^Key/, '')) => ({
  key, code, ctrlKey: held.includes('ctrl'), metaKey: held.includes('meta'), shiftKey: held.includes('shift'), altKey: held.includes('alt'),
});

describe('terminalKey', () => {
  it('copies with Ctrl+C only what is selected', () => {
    assert.equal(terminalKey(press('KeyC', ['ctrl']), false, false), null);
    assert.deepEqual(terminalKey(press('KeyC', ['ctrl']), false, true), { action: 'copy' });
    assert.deepEqual(terminalKey(press('KeyC', ['ctrl', 'shift']), false, false), { action: 'copy' });
    assert.deepEqual(terminalKey(press('KeyV', ['ctrl']), false, false), { action: 'browser' });
  });

  it('leaves every Ctrl key to the shell on macOS', () => {
    for (const code of ['KeyC', 'KeyF', 'KeyV', 'KeyW']) assert.equal(terminalKey(press(code, ['ctrl']), true, true), null);
    assert.deepEqual(terminalKey(press('KeyF', ['meta']), true, false), { action: 'find' });
  });

  it('moves by word and line on macOS', () => {
    assert.deepEqual(terminalKey(press('ArrowLeft', ['alt']), true, false), { action: 'send', data: '\x1bb' });
    assert.deepEqual(terminalKey(press('ArrowRight', ['meta']), true, false), { action: 'send', data: '\x05' });
    assert.equal(terminalKey(press('ArrowLeft', ['alt']), false, false), null);
  });
});
