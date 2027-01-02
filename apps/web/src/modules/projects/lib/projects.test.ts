import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findIndent, fromBase64, readFile, toBase64, writeFile } from './encoding.ts';
import { parseFileQuery, searchFiles } from './fileSearch.ts';
import { imageType, languageOf } from './languages.ts';
import { foldersTo, fullPath, isWithin, movedPath } from './paths.ts';

const bytesOf = (...bytes: number[]) => Uint8Array.from(bytes);

test('a file is written as it was read, in every encoding', () => {
  const text = 'ğüşıöç İ\r\nsecond\r\n';
  for (const encoding of ['UTF-8', 'UTF-8 (BOM)', 'UTF-16 LE', 'UTF-16 BE', 'Windows-1254'] as const) {
    const bytes = writeFile({ text: text.replaceAll('\r\n', '\n'), encoding, lineEnding: 'CRLF' });
    const file = readFile(bytes);
    assert.deepEqual(file, { text: 'ğüşıöç İ\nsecond\n', encoding, lineEnding: 'CRLF' });
    assert.deepEqual(writeFile(file!), bytes);
  }
});

test('every byte of Windows-1254 survives', () => {
  const bytes = Uint8Array.from({ length: 255 }, (_, index) => index + 1).filter((byte) => byte !== 13);
  assert.deepEqual(writeFile(readFile(bytes)!), bytes);
});

test('letters that an encoding does not have are not lost in silence', () => {
  assert.throws(() => writeFile({ text: 'ok 😀', encoding: 'Windows-1254', lineEnding: 'LF' }), /"😀" cannot be saved/);
});

test('binary files are not text, and empty ones are', () => {
  assert.equal(readFile(bytesOf(0x7f, 0x45, 0, 1, 2, 3, 0xff, 9)), null);
  assert.deepEqual(readFile(bytesOf()), { text: '', encoding: 'UTF-8', lineEnding: 'LF' });
});

test('base64 of large files', () => {
  const bytes = Uint8Array.from({ length: 100_001 }, (_, index) => index % 256);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
});

test('the indentation is found', () => {
  assert.equal(findIndent('a {\n  b {\n    c\n  }\n}\n'), '  ');
  assert.equal(findIndent('a:\n    b\n    c:\n        d'), '    ');
  assert.equal(findIndent('a\n\tb\n'), '\t');
  assert.equal(findIndent('/**\n * x\n */\na'), null);
});

test('languages by the name of the file', () => {
  const label = (path: string) => languageOf(path).label;
  assert.equal(label('src/main.ts'), 'TypeScript');
  assert.equal(label('Dockerfile'), 'Dockerfile');
  assert.equal(label('api/Dockerfile.prod'), 'Dockerfile');
  assert.equal(label('tsconfig.build.json'), 'JSON with Comments');
  assert.equal(label('package.json'), 'JSON');
  assert.equal(label('.env.local'), 'Properties');
  assert.equal(label('pom.xml'), 'XML');
  assert.equal(label('java'), 'Plain Text');
  assert.equal(label('constructor'), 'Plain Text');
  assert.equal(label('a.constructor'), 'Plain Text');
  assert.equal(imageType('a/b.JPG'), 'image/jpeg');
  assert.equal(imageType('a/b.svg'), null);
});

test('paths', () => {
  assert.equal(fullPath({ path: 'C:\\work\\api' }, 'src/a.ts'), 'C:\\work\\api\\src\\a.ts');
  assert.equal(fullPath({ path: '/' }, 'a'), '/a');
  assert.deepEqual(foldersTo('a/b/c.ts'), ['a', 'a/b']);
  assert.ok(!isWithin('src2/a', 'src'));
  assert.equal(movedPath('src/app/a.ts', 'src/app', 'lib'), 'lib/a.ts');
  assert.equal(movedPath('src/apple.ts', 'src/app', 'lib'), 'src/apple.ts');
});

test('files are found by name first, then by folder', () => {
  const files = ['src/users/users.service.ts', 'src/main.ts', 'src/users/dto/create-user.dto.ts', 'main/readme.md'].map((path) => ({ projectId: 'p', path }));
  const find = (text: string, recent: string[] = []) => searchFiles(files, text, { recent, projectId: null }).map(({ path }) => path);
  assert.equal(find('main')[0], 'src/main.ts');
  assert.equal(find('us.se')[0], 'src/users/users.service.ts');
  assert.equal(find('dto/create')[0], 'src/users/dto/create-user.dto.ts');
  assert.deepEqual(find('zzz'), []);
  assert.deepEqual(find('', ['p/src/main.ts', 'p/gone']), ['src/main.ts']);
  assert.deepEqual(parseFileQuery('main.ts:20'), { text: 'main.ts', line: 20 });
  assert.deepEqual(parseFileQuery('main.ts:'), { text: 'main.ts', line: null });
  assert.deepEqual(parseFileQuery('src\\a b'), { text: 'src/ab', line: null });
});
