import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiChatAttachment, AiChatMessage } from '@tiger-developer-platform/contracts';

import { DEFAULT_PROMPTS, normalizePrompts } from '../../../core/ai/prompts.ts';
import { isBinary, shortened } from './attachFile.ts';
import { queryTabOf } from './chatList.ts';
import { promptMenu, topicsOf, withPrompt } from './promptMenu.ts';

const attachment = (kind: string, tabId?: string) => ({ kind, tabId, title: '', text: '' }) as AiChatAttachment;

test('stored prompts are cleaned, and the built-in ones used when there are none', () => {
  assert.equal(normalizePrompts(null), DEFAULT_PROMPTS);
  assert.deepEqual(normalizePrompts([]), []);
  assert.deepEqual(normalizePrompts([{ name: ' Açıkla ', text: ' Bu sorguyu açıkla ', topic: 'query' }, { name: 'x', text: 'y', topic: 'other' }, { name: '', text: 'y' }, null, { name: 'z' }]), [
    { name: 'Açıkla', text: 'Bu sorguyu açıkla', topic: 'query' },
    { name: 'x', text: 'y', topic: 'any' },
  ]);
  assert.deepEqual(normalizePrompts(DEFAULT_PROMPTS), DEFAULT_PROMPTS);
});

test('prompts for what is attached come first', () => {
  assert.deepEqual(topicsOf([attachment('query'), attachment('image'), attachment('load'), attachment('query')]), ['query', 'load', 'any']);
  const labels = (topics: Parameters<typeof promptMenu>[1]) => promptMenu(DEFAULT_PROMPTS, topics, () => {}).map((entry) => ('label' in entry ? entry.label : '-'));
  assert.deepEqual(labels(['load']), ['Interpret Results', '-', 'Query', 'Table Structure', 'HTTP Request', 'General']);
  assert.deepEqual(labels([]), ['Query', 'Table Structure', 'HTTP Request', 'Load Test', 'General']);
  assert.equal(withPrompt(' \n', 'Explain'), 'Explain');
  assert.equal(withPrompt('In short:\n', 'Explain'), 'In short:\n\nExplain');
});

test('a long file keeps its start and its end', () => {
  assert.equal(shortened('short', 10), 'short');
  const text = shortened(`${'a'.repeat(50)}${'b'.repeat(50)}`, 30);
  assert.ok(text.startsWith('a'.repeat(10)) && text.endsWith('b'.repeat(20)));
  assert.match(text, /70 characters are left out/);
});

test('binary files are recognized, colored logs are text', () => {
  assert.equal(isBinary('PK\x03\x04'), true);
  assert.equal(isBinary('\x1b[31mERROR\x1b[0m\tığüşöç\r\n'), false);
});

test('changes go to the query attached last', () => {
  const messages = [{ attachments: [attachment('query', 'a'), attachment('query', 'b')] }, { attachments: [attachment('request')] }] as unknown as AiChatMessage[];
  assert.equal(queryTabOf(messages), 'b');
  assert.equal(queryTabOf([]), null);
});
