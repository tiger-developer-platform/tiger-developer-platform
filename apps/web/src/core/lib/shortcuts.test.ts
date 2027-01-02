import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { shortcutFromEvent } from './shortcuts.ts';

const press = (key: string, code: string, held: Partial<Record<'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey', boolean>>) => ({
  key, code, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...held,
});

describe('shortcutFromEvent', () => {
  it('takes the backquote key by its place, with the real Ctrl key on macOS', () => {
    assert.equal(shortcutFromEvent(press('"', 'Backquote', { ctrlKey: true }), false), 'Ctrl+`');
    assert.equal(shortcutFromEvent(press('`', 'Backquote', { ctrlKey: true }), true), 'Ctrl+`');
  });

  it('uses Cmd for the others on macOS', () => {
    assert.equal(shortcutFromEvent(press('p', 'KeyP', { metaKey: true }), true), 'Ctrl+P');
    assert.equal(shortcutFromEvent(press('p', 'KeyP', { ctrlKey: true }), true), null);
  });
});
