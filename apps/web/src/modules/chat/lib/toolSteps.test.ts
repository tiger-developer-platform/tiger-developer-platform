import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiChatToolCall } from '@tiger-developer-platform/contracts';

import { answerParts, foldCalls, inputLine, inputParts, withCall } from './toolSteps.ts';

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

test('the input of a call is shown as it is, without anything hidden', () => {
  const input = (value: object, computer = true) => inputParts({ computer, input: JSON.stringify(value) } as AiChatToolCall);
  assert.deepEqual(input({ command: 'a\nb' }), [{ label: 'Command', text: 'a\nb' }]);
  assert.deepEqual(input({ path: 'x', old_text: 'ş', from_line: 2 }), [{ label: 'Path', text: 'x' }, { label: 'Old text', text: 'ş' }, { label: 'From line', text: '2' }]);
  assert.equal(input({ command: 'ls \u202e\u200b#\r' })[0].text, 'ls \\u{202e}\\u{200b}#\\u{d}');
  assert.deepEqual(input({ a: 1 }, false), [{ label: 'Input', text: '{"a":1}' }]);
});

test('many calls become one line, without those the user has to see', () => {
  const calls = (...statuses: string[]) => statuses.map((status, id) => ({ id: String(id), status, computer: status === 'running' }) as unknown as AiChatToolCall);
  const ids = (...statuses: string[]) => Object.values(foldCalls(calls(...statuses))).map((part) => part.map(({ id }) => id).join(''));
  assert.deepEqual(ids('done', 'done', 'asking'), ['', '012']);
  assert.deepEqual(ids('done', 'asking', 'failed', 'running', 'declined'), ['024', '13']);
  assert.equal(inputLine({ input: '{"query":"a OR b","limit":5}' } as AiChatToolCall), 'a OR b · 5');
});
