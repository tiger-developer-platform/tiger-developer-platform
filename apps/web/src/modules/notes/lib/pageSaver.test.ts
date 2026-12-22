import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import test from 'node:test';
import type { NotePage, SaveNotePagePayload } from '@tiger-developer-platform/contracts';

import { PageSaver } from './pageSaver.ts';

class Conflict extends Error {}

function setup(answer: (payload: SaveNotePagePayload, call: number) => Promise<void> | void = () => undefined) {
  const saves: SaveNotePagePayload[] = [];
  let revision = 1;
  const saver = new PageSaver({
    revision,
    delayMs: 5,
    retryMs: 5,
    isConflict: (error) => error instanceof Conflict,
    save: async (payload) => {
      saves.push(payload);
      await answer(payload, saves.length);
      if (payload.content) revision += 1;
      return { revision } as NotePage;
    },
  });
  return { saver, saves };
}

test('saves once after the last change, reading the content only then', async () => {
  const { saver, saves } = setup();
  let reads = 0;
  for (let index = 0; index < 3; index += 1) saver.changeContent(() => ({ index, reads: (reads += 1) }));
  saver.changeTitle('Title');
  assert.equal(saver.status().state, 'pending');
  await wait(40);
  assert.deepEqual(saves, [{ title: 'Title', content: { index: 2, reads: 1 }, revision: 1 }]);
  assert.equal(saver.status().state, 'saved');
  assert.equal(saver.dirty, false);
  assert.equal(saver.revision, 2);
});

test('a change during a save is saved after it, from the new revision', async () => {
  const { saver, saves } = setup(() => wait(10));
  saver.changeContent(() => ({ text: 'one' }));
  const first = saver.flush();
  saver.changeContent(() => ({ text: 'two' }));
  assert.equal(await saver.flush(), true);
  await first;
  assert.deepEqual(saves.map((save) => [save.content, save.revision]), [[{ text: 'one' }, 1], [{ text: 'two' }, 2]]);
});

test('tries again after an error', async () => {
  const { saver, saves } = setup((_, call) => {
    if (call === 1) throw new Error('offline');
  });
  saver.changeContent(() => ({ text: 'kept' }));
  assert.equal(await saver.flush(), false);
  assert.deepEqual(saver.status(), { state: 'error', error: 'offline' });
  assert.deepEqual(saver.unsaved()?.content, { text: 'kept' });
  await wait(40);
  assert.equal(saver.status().state, 'saved');
  assert.equal(saves.length, 2);
});

test('stops at a conflict until the user overwrites', async () => {
  const { saver, saves } = setup((payload) => {
    if (payload.content && payload.revision !== undefined) throw new Conflict();
  });
  saver.changeContent(() => ({ text: 'mine' }));
  assert.equal(await saver.flush(), false);
  saver.changeContent(() => ({ text: 'mine, edited' }));
  await wait(30);
  assert.equal(saves.length, 1);
  assert.equal(saver.status().state, 'conflict');
  assert.equal(await saver.overwrite(() => ({ text: 'mine, edited' })), true);
  assert.deepEqual(saves[1], { title: undefined, content: { text: 'mine, edited' }, revision: undefined });
  assert.equal(saver.status().state, 'saved');
});
