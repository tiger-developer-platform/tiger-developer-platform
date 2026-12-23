import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fromMarkdown } from './fromMarkdown.ts';
import { toMarkdown } from './markdown.ts';

const roundTrip = (markdown: string) => toMarkdown('T', fromMarkdown(markdown), () => '').replace('# T\n\n', '');

test('Markdown survives the way into a page and back', () => {
  const markdown = [
    '## Why **slow**',
    'It reads *every* row of `orders`, see [the docs](<https://a.example/x>). ~~No~~',
    '1. Add an index\n2. Select less\n   - only what you need',
    '- [x] Checked\n- [ ] Open',
    '> Careful',
    '```sql\nSELECT 1;\n-- a < b\n```',
    '| Step | Time |\n| --- | --- |\n| Before | 840 ms |',
    '---',
  ].join('\n\n');
  assert.equal(roundTrip(markdown), `${markdown}\n`);
});

test('HTML and images are not taken over', () => {
  const text = JSON.stringify(fromMarkdown('<script>alert(1)</script>\n\n![x](https://a.example/t.png) [bad](javascript:alert(1)) a &lt; b'));
  assert.match(text, /<script>alert\(1\)/);
  assert.doesNotMatch(text, /noteImage|"href":"javascript/);
  assert.match(text, /a < b/);
});

test('documents have the shape the editor needs', () => {
  assert.deepEqual(fromMarkdown(''), { type: 'doc', content: [{ type: 'paragraph' }] });
  // An item starts with a paragraph, and a list with one plain item is not a list of tasks.
  assert.deepEqual(fromMarkdown('- ```\n  a\n  ```').content?.[0].content?.[0].content?.map((node) => node.type), ['paragraph', 'codeBlock']);
  assert.equal(fromMarkdown('- [ ] a\n- b').content?.[0].type, 'bulletList');
  assert.deepEqual(fromMarkdown('**`a`**').content?.[0].content, [{ type: 'text', text: 'a', marks: [{ type: 'code' }] }]);
});
