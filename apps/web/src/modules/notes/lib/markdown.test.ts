import assert from 'node:assert/strict';
import test from 'node:test';

import { fileName, toMarkdown, type DocNode } from './markdown.ts';

const text = (value: string, ...marks: string[]): DocNode => ({ type: 'text', text: value, marks: marks.map((type) => ({ type })) });
const p = (...content: DocNode[]): DocNode => ({ type: 'paragraph', content });
const body = (...content: DocNode[]) => toMarkdown('T', { type: 'doc', content }, (id) => `asset/${id}`).replace(/^# T\n\n/, '');

test('writes marks, links and escapes', () => {
  assert.equal(body(p(text('a '), text('bold ', 'bold'), text('x', 'italic'))), 'a **bold** *x*\n');
  assert.equal(body(p({ type: 'text', text: 'site', marks: [{ type: 'link', attrs: { href: 'https://a.b/c d' } }] })), '[site](<https://a.b/c d>)\n');
  assert.equal(body(p(text('a`b', 'code'))), '``a`b``\n');
  assert.equal(body(p(text('snake_case *x*'))), 'snake\\_case \\*x\\*\n');
  assert.equal(body(p(text('# not a heading')), p(text('1. not a list'))), '\\# not a heading\n\n1\\. not a list\n');
});

test('writes nested lists and tasks', () => {
  const nested: DocNode = { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('in'))] }] };
  assert.equal(body({ type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(text('one')), nested] }, { type: 'listItem', content: [p(text('two'))] }] }), '3. one\n   - in\n4. two\n');
  assert.equal(
    body({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p(text('done'))] }, { type: 'taskItem', attrs: { checked: false }, content: [p(text('open'))] }] }),
    '- [x] done\n- [ ] open\n',
  );
});

test('writes code, quotes, tables and images', () => {
  assert.equal(body({ type: 'codeBlock', attrs: { language: 'sql' }, content: [text('select 1;\n\n-- ```')] }), '````sql\nselect 1;\n\n-- ```\n````\n');
  assert.equal(body({ type: 'blockquote', content: [p(text('a')), p(text('b'))] }), '> a\n>\n> b\n');
  const cell = (value: string): DocNode => ({ type: 'tableCell', content: [p(text(value))] });
  assert.equal(body({ type: 'table', content: [{ type: 'tableRow', content: [cell('a|b'), cell('c')] }, { type: 'tableRow', content: [cell('1')] }] }), '| a\\|b | c |\n| --- | --- |\n| 1 |  |\n');
  assert.equal(body({ type: 'noteImage', attrs: { assetId: 'x', alt: 'Pic' } }), '![Pic](asset/x)\n');
});

test('makes file names Windows accepts', () => {
  assert.equal(fileName('a/b: "c"?'), 'a b c');
  assert.equal(fileName(' ... '), 'Untitled page');
});
