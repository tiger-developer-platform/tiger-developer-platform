import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { describeFontFile, fontStack, readFontInfo } from './fonts.ts';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings.ts';

describe('normalizeSettings', () => {
  it('reads the terminal, which older settings do not have', () => {
    assert.deepEqual(normalizeSettings({}).terminal, DEFAULT_SETTINGS.terminal);
    const { terminal } = normalizeSettings({ terminal: { shell: 'pwsh', folder: 5, fontSize: 99, cursor: 'x', cursorBlink: false } });
    assert.deepEqual(terminal, { ...DEFAULT_SETTINGS.terminal, shell: 'pwsh', fontSize: 32, cursorBlink: false });
  });

  it('keeps the old flat settings and fills in the new ones', () => {
    const settings = normalizeSettings({ maxRows: 500, timeoutSeconds: 10, pageSize: 50, theme: 'light' });
    assert.equal(settings.maxRows, 500);
    assert.equal(settings.theme, 'light');
    assert.deepEqual(settings.editor, DEFAULT_SETTINGS.editor);
    assert.deepEqual(settings.fonts, DEFAULT_SETTINGS.fonts);
  });

  it('clamps and repairs bad values', () => {
    const settings = normalizeSettings({
      maxRows: 'abc',
      theme: 'neon',
      fonts: { editor: 'Fira "Code"; }', ui: 42 },
      editor: { fontSize: 2, lineHeight: 1.234, tabSize: 3, wordWrap: 'yes' },
      results: { density: 'huge', nullText: 'x'.repeat(50) },
    });
    assert.equal(settings.maxRows, DEFAULT_SETTINGS.maxRows);
    assert.equal(settings.theme, 'dark');
    assert.equal(settings.fonts.editor, 'Fira Code');
    assert.equal(settings.fonts.ui, '');
    assert.equal(settings.editor.fontSize, 9);
    assert.equal(settings.editor.lineHeight, 1.2);
    assert.equal(settings.editor.tabSize, 2);
    assert.equal(settings.editor.wordWrap, true);
    assert.deepEqual(settings.results.padding, { vertical: 6, horizontal: 10 });
    assert.equal(settings.results.nullText.length, 20);
  });

  it('reads cell padding, or derives it from an earlier density preset', () => {
    assert.deepEqual(
      normalizeSettings({ results: { density: 'compact' } }).results.padding,
      { vertical: 3, horizontal: 6 },
    );
    assert.deepEqual(
      normalizeSettings({ results: { density: 'compact', padding: { vertical: 99, horizontal: 'x' } } }).results.padding,
      { vertical: 20, horizontal: 10 },
    );
  });

  it('survives garbage', () => {
    assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
    assert.deepEqual(normalizeSettings('x'), DEFAULT_SETTINGS);
  });
});

describe('fonts', () => {
  it('guesses family, weight and style from file names', () => {
    assert.deepEqual(describeFontFile('JetBrainsMono-BoldItalic.ttf'), {
      family: 'JetBrainsMono',
      weight: 700,
      style: 'italic',
    });
    assert.deepEqual(describeFontFile('Inter-SemiBold.woff2'), { family: 'Inter', weight: 600, style: 'normal' });
    assert.deepEqual(describeFontFile('Fira Code Regular.otf'), { family: 'Fira Code', weight: 400, style: 'normal' });
    assert.deepEqual(describeFontFile('MyFont.woff'), { family: 'MyFont', weight: 400, style: 'normal' });
  });

  it('reads the family, weight and italic flag from a TrueType file', () => {
    assert.deepEqual(readFontInfo(fakeTrueType('Fancy Mono', 700, true)), {
      family: 'Fancy Mono',
      weight: 700,
      style: 'italic',
    });
    assert.equal(readFontInfo(new TextEncoder().encode('wOF2xxxxxxxxxxxx').buffer), null);
  });

  it('falls back to the role default', () => {
    assert.match(fontStack('Fira Code', 'editor'), /^"Fira Code", .*monospace$/);
    assert.match(fontStack('', 'ui'), /sans-serif$/);
  });
});

/** Smallest TrueType layout with OS/2 and name tables. */
function fakeTrueType(family: string, weight: number, italic: boolean): ArrayBuffer {
  const utf16 = [...family].flatMap((char) => [0, char.charCodeAt(0)]);
  const nameTable = [
    0, 0, 0, 1, 0, 18, // format, count, stringOffset
    0, 3, 0, 1, 0x04, 0x09, 0, 1, 0, utf16.length, 0, 0, // Windows, en-US, nameID 1
    ...utf16,
  ];
  const os2 = new Array(64).fill(0);
  os2[4] = weight >> 8;
  os2[5] = weight & 0xff;
  os2[63] = italic ? 1 : 0;

  const header = 12 + 2 * 16;
  const os2Offset = header;
  const nameOffset = header + os2.length;
  const bytes = new Uint8Array(nameOffset + nameTable.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, 2);
  const record = (index: number, tag: string, offset: number, length: number) => {
    const at = 12 + index * 16;
    [...tag].forEach((char, i) => view.setUint8(at + i, char.charCodeAt(0)));
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, length);
  };
  record(0, 'OS/2', os2Offset, os2.length);
  record(1, 'name', nameOffset, nameTable.length);
  bytes.set(os2, os2Offset);
  bytes.set(nameTable, nameOffset);
  return bytes.buffer;
}
