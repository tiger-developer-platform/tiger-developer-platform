import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiChatToolCall } from '@tiger-developer-platform/contracts';

import { answerParts, withCall } from './toolSteps.ts';

const call = (id: string, position: number, status = 'done') => ({ id, position, status }) as AiChatToolCall;

test('tool calls are shown where they were made', () => {
  const shown = (text: string, calls: AiChatToolCall[]) => answerParts(text, calls).map((part) => (part.kind === 'text' ? part.text : part.calls.map(({ id }) => id)));
  assert.deepEqual(shown('One.\n\nTwo.', [call('a', 4), call('b', 4), call('c', 10)]), ['One.', ['a', 'b'], '\n\nTwo.', ['c']]);
  assert.deepEqual(shown('Two.', [call('a', 0)]), [['a'], 'Two.']);
  assert.deepEqual(shown('Only text', []), ['Only text']);
  assert.deepEqual(shown('', []), []);
});

test('a call is replaced by its next state', () => {
  const calls = withCall([call('a', 0), call('b', 0, 'asking')], call('b', 0));
  assert.deepEqual(calls.map(({ id, status }) => [id, status]), [['a', 'done'], ['b', 'done']]);
  assert.equal(withCall(calls, call('c', 0)).length, 3);
});
