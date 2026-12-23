import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AiChat, AiChatMessage, AiSettings } from '@tiger-developer-platform/contracts';

import { databaseOf, groupByDate, usedTokens } from './chatList.ts';
import { codeAction, curlIn, highlightName, languageOf } from './codeActions.ts';
import { decodeEntities, safeLink } from '../../../core/lib/markdownText.ts';
import { pickModel, usableProviders } from './models.ts';

test('code blocks go to the tool that can use them', () => {
  assert.equal(languageOf('SQL title="x"'), 'sql');
  assert.equal(highlightName('postgresql'), 'sql');
  assert.equal(codeAction('sql', 'SELECT 1', false), 'sql');
  assert.equal(codeAction('javascript', 'db.a.find()', true), 'sql');
  assert.equal(codeAction('javascript', 'let a', false), null);
  assert.equal(codeAction('bash', 'curl https://a.example', false), 'curl');
  assert.equal(codeAction('bash', 'npm install', false), null);
});

test('one cURL command is found behind comments and a prompt', () => {
  assert.equal(curlIn("# list\n\n$ curl 'https://a.example' \\\n  -H 'A: b'"), "curl 'https://a.example' \\\n  -H 'A: b'");
  assert.equal(curlIn('curl https://a.example\ncurl https://b.example'), null);
  assert.equal(curlIn('curlew'), null);
});

test('entities are decoded and only web and mail links open', () => {
  assert.equal(decodeEntities('a &lt; b &amp;&amp; c &#8364; &#x20AC; &unknown; &#0;'), 'a < b && c € € &unknown; &#0;');
  assert.equal(safeLink('https://a.example/x'), 'https://a.example/x');
  for (const href of ['javascript:alert(1)', 'file:///c:/x', 'data:text/html,x', '/relative']) assert.equal(safeLink(href), null);
});

const provider = (id: string, patch: object = {}) => ({ id, label: id, needsKey: true, needsSignIn: false, hasKey: true, baseUrl: 'https://x', editableUrl: false, keyUrl: null, model: '', models: [], ...patch });
const settings = (patch: object = {}) =>
  ({
    enabled: true,
    provider: 'openai',
    providers: [
      provider('anthropic', { model: 'claude-a', models: [{ id: 'claude-a', label: 'A', hint: '' }] }),
      provider('openai', { model: 'gpt-a' }),
      provider('gemini', { hasKey: false, model: 'g' }),
      provider('ollama', { needsKey: false, hasKey: false }),
      provider('copilot', { needsKey: false, hasKey: false, needsSignIn: true, baseUrl: '', model: 'auto' }),
    ],
    ...patch,
  }) as unknown as AiSettings;

test('only providers that are set up can be chosen', () => {
  assert.deepEqual(
    usableProviders(settings()).map((item) => item.id),
    ['anthropic', 'openai', 'copilot'],
  );
  assert.deepEqual(usableProviders(settings({ enabled: false })), []);
});

test('a chat keeps its model while it can be used', () => {
  assert.deepEqual(pickModel(settings(), null, { id: 'chat', title: 'A chat is wanted too', provider: 'copilot', model: 'x' } as AiChat), { provider: 'copilot', model: 'x' });
  assert.deepEqual(pickModel(settings(), { provider: 'gemini', model: 'g' }), { provider: 'openai', model: 'gpt-a' });
  assert.deepEqual(pickModel(settings(), { provider: 'anthropic', model: 'claude-gone' }), { provider: 'openai', model: 'gpt-a' });
  assert.equal(pickModel(settings({ enabled: false }), { provider: 'openai', model: 'gpt-a' }), null);
});

test('chats are grouped by day', () => {
  const now = new Date(2026, 11, 23, 9);
  const at = (...date: [number, number, number, number]) => ({ id: String(date), updatedAt: new Date(...date).toISOString() }) as AiChat;
  const groups = groupByDate([at(2026, 11, 23, 0), at(2026, 11, 22, 23), at(2026, 11, 22, 0), at(2026, 11, 21, 23), at(2026, 11, 1, 0), at(2025, 1, 1, 0)], now);
  assert.deepEqual(
    groups.map((group) => [group.label, group.chats.length]),
    [
      ['Today', 1],
      ['Yesterday', 2],
      ['Previous 7 days', 1],
      ['Previous 30 days', 1],
      ['Older', 1],
    ],
  );
});

test('tokens are added up, and SQL goes to the database attached last', () => {
  const message = (inputTokens: number, ...connections: string[]) => ({ inputTokens, outputTokens: 1, attachments: connections.map((connectionId) => ({ connectionId })) }) as unknown as AiChatMessage;
  const messages = [message(1, 'a'), message(2, 'b'), message(3)];
  assert.equal(usedTokens(messages), 9);
  assert.equal(databaseOf(messages)?.connectionId, 'b');
  assert.equal(databaseOf([]), null);
});
