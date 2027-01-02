import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { inputQueue } from './inputQueue.ts';

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('inputQueue', () => {
  it('sends one piece at a time, and what came meanwhile together', async () => {
    const sent: string[] = [];
    const answers: Array<() => void> = [];
    const push = inputQueue((data) => {
      sent.push(data);
      return new Promise((resolve) => answers.push(resolve));
    });
    push('l');
    push('s');
    push('\r');
    await settle();
    assert.deepEqual(sent, ['l']);
    answers[0]();
    await settle();
    assert.deepEqual(sent, ['l', 's\r']);
  });

  it('splits a long paste, but no character', async () => {
    const sent: string[] = [];
    const push = inputQueue(async (data) => void sent.push(data), 3);
    push('ab😀cdef');
    await settle();
    assert.deepEqual(sent, ['ab😀', 'cde', 'f']);
  });

  it('goes on after a failure', async () => {
    const sent: string[] = [];
    const push = inputQueue(async (data) => {
      sent.push(data);
      if (data === 'x') throw new Error('closed');
    });
    push('x');
    push('lost');
    await settle();
    push('y');
    await settle();
    assert.deepEqual(sent, ['x', 'y']);
  });
});
