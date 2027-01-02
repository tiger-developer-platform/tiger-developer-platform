import { Text } from '@codemirror/state';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { offsetOf, pathOf, placesOf, positionOf, renameIn, suggestionsOf, toSnippet, uriOf } from './languageText.ts';

const doc = Text.of(['const a = user.na;', 'x']);
const range = (line: number, from: number, to: number) => ({ start: { line, character: from }, end: { line, character: to } });

test('addresses of files, in the ways servers write them', () => {
  const mac = 'file:///Users/me/my%20app';
  assert.equal(uriOf(mac, 'src/[id]/ş #1.ts'), 'file:///Users/me/my%20app/src/%5Bid%5D/%C5%9F%20%231.ts');
  assert.equal(pathOf(mac, uriOf(mac, 'src/[id]/ş #1.ts')), 'src/[id]/ş #1.ts');
  assert.equal(pathOf(mac, 'file:///Users/me/my app/a.ts'), 'a.ts');
  assert.equal(pathOf(mac, 'file:///Users/me/my%20app2/a.ts'), null);
  assert.equal(pathOf('file:///C:/work/app', 'file:///c%3A/work/app/src/a.ts'), 'src/a.ts');
  assert.equal(pathOf(mac, 'jdt://contents/java.base/java.lang/String.class?=x'), null);
});

test('places never leave the text', () => {
  assert.equal(offsetOf(doc, { line: 1, character: 1 }), 20);
  assert.equal(offsetOf(doc, { line: 0, character: 99 }), 18);
  assert.equal(offsetOf(doc, { line: 9, character: 0 }), doc.length);
  assert.deepEqual(positionOf(doc, 19), { line: 1, character: 0 });
  assert.deepEqual(placesOf(null), []);
  assert.deepEqual(placesOf({ uri: 'a', range: range(0, 0, 1) }), [{ uri: 'a', range: range(0, 0, 1) }]);
  assert.deepEqual(placesOf([{ targetUri: 'b', targetRange: range(0, 0, 9), targetSelectionRange: range(0, 1, 2) }]), [{ uri: 'b', range: range(0, 1, 2) }]);
});

test('snippets of the protocol', () => {
  assert.equal(toSnippet('add(${1:a}, ${2:b})$0'), 'add(${1:a}, ${2:b})${9999}');
  assert.equal(toSnippet('for ($1) {\n\t${0}\n}'), 'for (${1}) {\n\t${9999}\n}');
  assert.equal(toSnippet('${1|public,private|} \\$x \\\\'), '${1:public} $x \\');
  assert.equal(toSnippet('`\\${name}`'), '`$\\{name}`');
});

test('suggestions in the order of the server, with their own places', () => {
  const answer = {
    items: [
      { label: 'near', sortText: '16', kind: 3, labelDetails: { description: './near' } },
      { label: 'name', sortText: '11', kind: 5, textEdit: { newText: 'name', range: range(0, 15, 17) } },
      { label: 'nav', sortText: '11', filterText: '.nav', textEdit: { newText: '?.nav', range: range(0, 14, 17) } },
      { label: 'isNaN(double v)', filterText: 'isNaN(double v) : boolean', insertText: 'isNaN(${1:v})', insertTextFormat: 2, sortText: '12' },
    ],
    itemDefaults: { data: 7 },
  };
  const [near, name, nav, method] = suggestionsOf(answer, doc, 15, 17);
  assert.deepEqual([near.detail, near.type, near.item.data, near.text], ['./near', 'function', 7, 'near']);
  assert.ok(name.boost > method.boost && method.boost > near.boost);
  assert.deepEqual([name.before, name.after, nav.before, nav.text, nav.label, nav.displayLabel], [0, 0, 1, '?.nav', 'nav', undefined]);
  assert.deepEqual([method.label, method.snippet], ['isNaN(double v)', true]);
});

test('a new name is only put where the old one is', () => {
  const edits = [{ range: range(0, 10, 14), newText: 'person' }, { range: range(0, 6, 7), newText: 'user: b' }];
  assert.equal(renameIn(doc, edits, 'user'), null);
  assert.deepEqual(renameIn(doc, edits.slice(0, 1), 'user'), [{ from: 10, to: 14, insert: 'person' }]);
});
