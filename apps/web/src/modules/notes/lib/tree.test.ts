import assert from 'node:assert/strict';
import test from 'node:test';
import type { NotePage, NotesTree } from '@tiger-developer-platform/contracts';

import { dropMove, pageLocation, subtreeIds } from './tree.ts';

const page = (id: string, sectionId: string, parentId: string | null = null) => ({ id, sectionId, parentId, title: id }) as NotePage;
const tree: NotesTree = {
  notebooks: ['n1', 'n2', 'n3'].map((id, position) => ({ id, name: id, color: 'blue', position })),
  sections: [
    { id: 's1', notebookId: 'n1', name: 's1', color: 'blue', position: 0 },
    { id: 's2', notebookId: 'n1', name: 's2', color: 'blue', position: 1 },
    { id: 's3', notebookId: 'n2', name: 's3', color: 'blue', position: 0 },
  ],
  pages: [page('a', 's1'), page('a1', 's1', 'a'), page('a11', 's1', 'a1'), page('b', 's1'), page('c', 's1'), page('d', 's3')],
};

test('a page drops before, after or into another page', () => {
  const drop = (id: string, target: string, zone: 'before' | 'into' | 'after') => dropMove(tree, { kind: 'page', id }, { kind: 'page', id: target }, zone);
  assert.deepEqual(drop('c', 'a', 'before'), { kind: 'page', id: 'c', sectionId: 's1', parentId: null, beforeId: 'a' });
  assert.deepEqual(drop('a', 'b', 'after'), { kind: 'page', id: 'a', sectionId: 's1', parentId: null, beforeId: 'c' });
  // The dragged page itself is not counted as the next one.
  assert.deepEqual(drop('b', 'a', 'after'), { kind: 'page', id: 'b', sectionId: 's1', parentId: null, beforeId: 'c' });
  assert.deepEqual(drop('b', 'c', 'after'), { kind: 'page', id: 'b', sectionId: 's1', parentId: null, beforeId: null });
  assert.deepEqual(drop('d', 'a1', 'into'), { kind: 'page', id: 'd', sectionId: 's1', parentId: 'a1', beforeId: null });
  assert.equal(drop('a', 'a11', 'into'), null);
  assert.equal(drop('a', 'a', 'after'), null);
});

test('sections and notebooks drop only where they fit', () => {
  assert.deepEqual(dropMove(tree, { kind: 'page', id: 'a' }, { kind: 'section', id: 's3' }, 'into'), { kind: 'page', id: 'a', sectionId: 's3', parentId: null, beforeId: null });
  assert.equal(dropMove(tree, { kind: 'page', id: 'a' }, { kind: 'notebook', id: 'n2' }, 'into'), null);
  assert.deepEqual(dropMove(tree, { kind: 'section', id: 's3' }, { kind: 'section', id: 's1' }, 'after'), { kind: 'section', id: 's3', notebookId: 'n1', beforeId: 's2' });
  assert.deepEqual(dropMove(tree, { kind: 'section', id: 's1' }, { kind: 'notebook', id: 'n3' }, 'into'), { kind: 'section', id: 's1', notebookId: 'n3', beforeId: null });
  assert.deepEqual(dropMove(tree, { kind: 'notebook', id: 'n3' }, { kind: 'notebook', id: 'n1' }, 'after'), { kind: 'notebook', id: 'n3', beforeId: 'n2' });
  assert.equal(dropMove(tree, { kind: 'notebook', id: 'n3' }, { kind: 'section', id: 's1' }, 'after'), null);
});

test('finds what a page is in and what is under it', () => {
  assert.deepEqual([...subtreeIds(tree.pages, 'a')], ['a', 'a1', 'a11']);
  const { section, notebook } = pageLocation(tree, 'd');
  assert.deepEqual([section?.id, notebook?.id], ['s3', 'n2']);
  assert.equal(pageLocation(null, 'd').page, null);
});
