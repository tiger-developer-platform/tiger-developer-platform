import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { appendEntries, closeText, createWebSocketDraft, entryOf, hexBytes, MAX_ENTRIES, toConnect, toMessage, withWebSocketScheme } from './websocket.ts';

describe('WebSocket drafts', () => {
  it('repair stored drafts', () => {
    const draft = createWebSocketDraft({ url: 'ws://x', headers: [{ name: 'A', value: '1' }], auth: { type: 'inherit' }, format: 'xml' });
    assert.equal(draft.headers[0].name, 'A');
    assert.equal(draft.auth.type, 'none');
    assert.equal(draft.format, 'text');
    assert.equal(withWebSocketScheme('localhost:8080/ws'), 'ws://localhost:8080/ws');
    assert.equal(withWebSocketScheme('wss://a.test'), 'wss://a.test');
  });

  it('connect with variables, auth headers, API keys and subprotocols', () => {
    const draft = createWebSocketDraft({
      url: '{{host}}/socket',
      headers: [{ name: 'X-Room', value: '{{room}}' }],
      protocols: 'chat, , json',
      auth: { type: 'apikey', keyName: 'key', keyValue: '{{key}}', keyIn: 'query' },
    });
    assert.deepEqual(toConnect(draft, { host: 'wss://rt.test', room: 'lobby', key: 's3' }, 'tab-1'), {
      url: 'wss://rt.test/socket?key=s3',
      headers: [{ name: 'X-Room', value: 'lobby' }],
      protocols: ['chat', 'json'],
    });
    const bearer = toConnect(createWebSocketDraft({ url: 'ws://a', auth: { type: 'bearer', token: 't' }, insecure: true }), {}, 'tab-1');
    assert.deepEqual(bearer.headers, [{ name: 'Authorization', value: 'Bearer t' }]);
    assert.equal(bearer.insecure, true);
    const oauth = toConnect(createWebSocketDraft({ url: 'ws://a', auth: { type: 'oauth2', tokenUrl: 'https://id/token', clientId: 'c', grantType: 'client_credentials' } }), {}, 'tab-9');
    assert.equal(oauth.oauth?.owner, 'tab-9');
  });
});

describe('WebSocket messages', () => {
  it('check JSON and read binary as hex or base64', () => {
    assert.deepEqual(toMessage('{"a":1}', 'json'), { message: { data: '{"a":1}' } });
    assert.match('error' in toMessage('{a', 'json') ? (toMessage('{a', 'json') as { error: string }).error : '', /not valid JSON/);
    assert.deepEqual(toMessage('01 ff 2a', 'binary'), { message: { data: 'Af8q', binary: true } });
    assert.deepEqual(toMessage('Af8q', 'binary'), { message: { data: 'Af8q', binary: true } });
    assert.ok('error' in toMessage('xyz', 'binary'));
    assert.deepEqual(toMessage('{not json', 'text'), { message: { data: '{not json' } });
    assert.equal(hexBytes('Af8q'), '01 ff 2a');
    assert.equal(hexBytes('Af8q', 2), '01 ff …');
  });

  it('turn events into log lines and keep the newest', () => {
    assert.equal(entryOf({ type: 'open', id: 'x', protocol: 'chat', at: 1 })?.data, 'Connected (subprotocol chat)');
    assert.equal(entryOf({ type: 'message', direction: 'in', data: 'hi', binary: false, size: 2, at: 1 })?.kind, 'in');
    assert.equal(closeText(1006, ''), 'Disconnected: 1006 connection lost');
    assert.equal(closeText(4001, 'kicked'), 'Disconnected: 4001 – kicked');
    const many = Array.from({ length: MAX_ENTRIES }, (_, index) => ({ id: String(index), kind: 'in' as const, data: '', binary: false, size: 0, at: index }));
    const kept = appendEntries(many, [{ id: 'new', kind: 'out', data: '', binary: false, size: 0, at: 0 }]);
    assert.equal(kept.length, MAX_ENTRIES);
    assert.equal(kept.at(-1)?.id, 'new');
    assert.equal(kept[0].id, '1');
  });
});
