import * as fs from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { AiChatEvent, AiChatMessage, SendAiChatPayload } from '@tiger-developer-platform/contracts';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpProxyService } from '../../http/proxy/http-proxy.service';
import { AiService } from '../ai.service';
import { AiSettingsService } from '../ai-settings.service';
import type { CopilotService } from '../copilot/copilot.service';
import { SendChatDto } from './chat.dto';
import { ChatService, toTurns } from './chat.service';

type Body = { messages: Array<{ role: string; content: string }>; model: string; stream?: boolean; stream_options?: unknown; [key: string]: unknown };

const CHAT = '0b6f2f52-6a0e-4a8c-9a53-0d1f6f9f0001';
const OTHER = '0b6f2f52-6a0e-4a8c-9a53-0d1f6f9f0002';

const chunk = (content: string, finish_reason: string | null = null) => ({ model: 'gpt-served', choices: [{ delta: { content }, finish_reason }] });
const USAGE = { model: 'gpt-served', choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } };

const events = (res: ServerResponse, ...parts: unknown[]) => {
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const part of parts) res.write(`data: ${typeof part === 'string' ? part : JSON.stringify(part)}\n\n`);
};

const anthropicEvents = (res: ServerResponse, text: string, stop_reason: string) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-served', content: [], stop_reason: null, usage: { input_tokens: 4, cache_read_input_tokens: 6, output_tokens: 0 } },
  });
  send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  for (const part of text.split(/(?<= )/)) send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: part } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason }, usage: { output_tokens: 5 } });
  send('message_stop', {});
  res.end();
};

describe('ChatService', () => {
  let directory: string;
  let storage: StorageService;
  let settings: AiSettingsService;
  let proxy: HttpProxyService;
  let chats: ChatService;
  let server: Server;
  let seen: Body[];
  let reply: (res: ServerResponse, body: Body) => void;
  const environment = { ...process.env };
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;

  const answerWith = (text: string) => (res: ServerResponse) => {
    events(res, chunk(text), chunk('', 'stop'), USAGE, '[DONE]');
    res.end();
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (data: Buffer) => (body += data.toString()));
      req.on('end', () => {
        seen.push(JSON.parse(body) as Body);
        reply(res, seen.at(-1)!);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-chat-'));
    process.env.TIGER_DATA_DIR = directory;
    process.env.TIGER_AI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    secrets.clear();
    seen = [];
    reply = answerWith('Hello');
    storage = new StorageService();
    storage.onModuleInit();
    settings = new AiSettingsService(storage, credentials);
    settings.save({ enabled: true, provider: 'openai', model: 'gpt-x', apiKey: 'sk-openai', sendBodies: true, confirmSend: true });
    settings.save({ enabled: true, provider: 'anthropic', model: 'claude-opus-5-6', apiKey: 'sk-ant', sendBodies: true, confirmSend: true });
    proxy = new HttpProxyService(storage, credentials);
    chats = new ChatService(storage, settings, new AiService(settings, proxy, {} as CopilotService));
  });

  afterEach(() => {
    chats.onModuleDestroy();
    proxy.onModuleDestroy();
    storage.onModuleDestroy();
    fs.rmSync(directory, { recursive: true, force: true });
    process.env = { ...environment };
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const ask = async (text: string, more: Partial<SendAiChatPayload> = {}, { id = CHAT, signal = new AbortController().signal, onEvent = (_: AiChatEvent) => {} } = {}) => {
    const received: AiChatEvent[] = [];
    await chats.send(
      id,
      { text, attachments: [], provider: 'openai', model: 'gpt-x', ...more },
      (event) => {
        received.push(event);
        onEvent(event);
      },
      signal,
    );
    const end = received.at(-1);
    if (end?.type !== 'end') throw new Error('No end event.');
    return { received, answer: end.answer };
  };
  const texts = (id = CHAT) => chats.get(id).messages.map((message) => message.text);

  it('streams an answer and keeps the conversation', async () => {
    reply = (res) => {
      events(res, chunk('Sel'), chunk('am'), chunk('', 'stop'), USAGE, '[DONE]');
      res.end();
    };
    const { received, answer } = await ask('Merhaba');
    expect(received.map((event) => (event.type === 'text' ? event.text : event.type))).toEqual(['start', 'Sel', 'am', 'end']);
    expect(answer).toMatchObject({ text: 'Selam', status: 'done', provider: 'openai', model: 'gpt-served', inputTokens: 12, outputTokens: 3 });
    expect(chats.get(CHAT)).toMatchObject({ title: 'Merhaba', provider: 'openai', model: 'gpt-x', messages: [{ role: 'user', text: 'Merhaba' }, { role: 'assistant', text: 'Selam' }] });

    await ask('Again');
    expect(seen[1].messages.map(({ role }) => role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(seen[1].messages[2].content).toBe('Selam');
  });

  it('joins events and characters that arrive in pieces', async () => {
    reply = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const bytes = Buffer.from(`: comment\r\n\r\ndata: ${JSON.stringify(chunk('şğ€', 'stop'))}\r\n\r\ndata: [DONE]\r\n\r\n`);
      let index = 0;
      const next = () => {
        if (index >= bytes.length) return res.end();
        res.write(bytes.subarray(index, (index += 7)));
        setImmediate(next);
      };
      next();
    };
    expect((await ask('x')).answer.text).toBe('şğ€');
  });

  it('sends attachments with the question, without where they came from', async () => {
    await ask('Why slow?', { attachments: [{ kind: 'query', title: 'Query 1', text: 'SELECT 1', connectionId: 'connection-1', databaseType: 'postgresql' }] });
    const sent = seen[0].messages[1].content;
    expect(sent).toContain('<attachment kind="Query" title="Query 1">\nSELECT 1\n</attachment>');
    expect(sent).not.toContain('connection-1');
    expect(chats.get(CHAT).messages[0].attachments[0].connectionId).toBe('connection-1');
  });

  it('sends images beside the question, in the form of each provider', async () => {
    const image = { mime: 'image/png' as const, data: 'aGk=' };
    const attachments = [{ kind: 'image' as const, title: 'error.png', text: '', image }];
    await ask('What is wrong?', { attachments });
    expect(seen[0].messages[1].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGk=' } },
      { type: 'text', text: expect.stringContaining('What is wrong?') as string },
    ]);
    reply = (res) => anthropicEvents(res, 'Ok', 'end_turn');
    await ask('', { attachments, provider: 'anthropic', model: 'claude-opus-5-6' });
    expect(seen[1].messages[0].content).toMatchObject([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }, { type: 'text' }]);
    // Later questions send it again, as the conversation is sent as a whole.
    expect(seen[1].messages.at(-1)?.content).toMatchObject([{ type: 'image' }, { type: 'text' }]);
  });

  it('says that the model may not read images when the provider refuses the question', async () => {
    reply = (res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid content' } }));
    };
    const hint = 'not every model can read';
    expect((await ask('x')).answer.error).not.toContain(hint);
    expect((await ask('x', { attachments: [{ kind: 'image', title: 'a.png', text: '', image: { mime: 'image/png', data: 'aGk=' } }] })).answer.error).toContain(hint);
  });

  it('accepts images only as images', async () => {
    const problems = (attachment: object) =>
      validate(plainToInstance(SendChatDto, { text: 'x', provider: 'openai', model: 'm', attachments: [attachment] }), { whitelist: true, forbidNonWhitelisted: true });
    expect(await problems({ kind: 'image', title: 'a.png', text: '', image: { mime: 'image/png', data: 'aGk=' } })).toEqual([]);
    expect(await problems({ kind: 'query', title: 'q', text: 'SELECT 1', tabId: 'tab-1' })).toEqual([]);
    expect(await problems({ kind: 'image', title: 'a.png', text: '' })).toHaveLength(1);
    expect(await problems({ kind: 'image', title: 'a.svg', text: '', image: { mime: 'image/svg+xml', data: 'aGk=' } })).toHaveLength(1);
    expect(await problems({ kind: 'image', title: 'a.png', text: '', image: { mime: 'image/png', data: '"><script>' } })).toHaveLength(1);
  });

  it('asks an edited question again without what followed', async () => {
    await ask('one');
    await ask('two');
    const second = chats.get(CHAT).messages[2];
    reply = answerWith('Better');
    await ask('two, better', { replaceFrom: second.id });
    expect(texts()).toEqual(['one', 'Hello', 'two, better', 'Better']);
    await expect(ask('x', { replaceFrom: second.id })).rejects.toThrow('no longer there');
    expect(texts()).toHaveLength(4);
  });

  it('keeps the text of an answer that was stopped', async () => {
    reply = (res) => events(res, chunk('Half'));
    const stop = new AbortController();
    const { answer } = await ask('x', {}, { signal: stop.signal, onEvent: (event) => event.type === 'text' && stop.abort() });
    expect(answer).toMatchObject({ text: 'Half', status: 'stopped', error: null });
    expect((await ask('y', {}, { onEvent: (event) => event.type === 'text' && chats.stop(CHAT) })).answer.status).toBe('stopped');
    expect(texts()).toEqual(['x', 'Half', 'y', 'Half']);
  });

  it('answers one question of a chat at a time', async () => {
    reply = (res) => events(res, chunk('Half'));
    const stop = new AbortController();
    let second: Promise<unknown> = Promise.resolve();
    await ask('x', {}, {
      signal: stop.signal,
      onEvent: (event) => {
        if (event.type !== 'text') return;
        second = expect(ask('y')).rejects.toThrow('still being answered');
        stop.abort();
      },
    });
    await second;
  });

  it('does not bring back a chat that was deleted during the answer', async () => {
    reply = (res) => events(res, chunk('Half'));
    const received: AiChatEvent[] = [];
    await chats.send(
      CHAT,
      { text: 'x', attachments: [], provider: 'openai', model: 'gpt-x' },
      (event) => {
        received.push(event);
        if (event.type === 'text') chats.delete(CHAT);
      },
      new AbortController().signal,
    );
    expect(received.map((event) => event.type)).toEqual(['start', 'text']);
    expect(chats.list('')).toEqual([]);
    expect(storage.getDatabase().prepare('SELECT count(*) FROM ai_chat_messages').pluck().get()).toBe(0);
  });

  it('saves a failed answer with the reason, without the key', async () => {
    reply = (res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Bad key sk-openai' } }));
    };
    const { answer } = await ask('x');
    expect(answer.status).toBe('failed');
    expect(answer.error).toContain('Bad key •••');
    expect(answer.error).not.toContain('sk-openai');
  });

  it('reports an error sent in the stream and a stream that ends early', async () => {
    reply = (res) => {
      events(res, chunk('Half'), { error: { message: 'Overloaded', code: 503 } });
      res.end();
    };
    expect((await ask('x')).answer).toMatchObject({ text: 'Half', status: 'failed', error: expect.stringContaining('Overloaded') as string });
    reply = (res) => {
      events(res, chunk('Half'));
      res.end();
    };
    expect((await ask('x')).answer).toMatchObject({ text: 'Half', status: 'failed' });
  });

  it('marks an answer cut at the length limit and drops a declined one', async () => {
    reply = (res) => {
      events(res, chunk('Long', 'length'), '[DONE]');
      res.end();
    };
    expect((await ask('x')).answer).toMatchObject({ text: 'Long', status: 'cut' });
    reply = (res) => {
      events(res, chunk('Half'), chunk('', 'content_filter'), '[DONE]');
      res.end();
    };
    expect((await ask('x')).answer).toMatchObject({ text: '', status: 'failed', error: expect.stringContaining('declined') as string });
  });

  it('works with servers that do not know the usage option or do not stream', async () => {
    reply = (res, body) => {
      if (body.stream_options) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unknown field: stream_options' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'local', choices: [{ message: { content: 'Whole' }, finish_reason: 'stop' }] }));
    };
    expect((await ask('x')).answer).toMatchObject({ text: 'Whole', status: 'done', model: 'local' });
    expect(seen).toHaveLength(2);
  });

  it('streams from Anthropic', async () => {
    reply = (res) => anthropicEvents(res, 'Hello there friend', 'end_turn');
    const { received, answer } = await ask('x', { provider: 'anthropic', model: 'claude-opus-5-6' });
    expect(received.filter((event) => event.type === 'text')).toHaveLength(3);
    expect(answer).toMatchObject({ text: 'Hello there friend', status: 'done', model: 'claude-served', inputTokens: 10, outputTokens: 5 });
    expect(seen[0]).toMatchObject({ stream: true, cache_control: { type: 'ephemeral' }, fallbacks: 'default' });

    reply = (res) => anthropicEvents(res, 'Half', 'refusal');
    expect((await ask('y', { provider: 'anthropic', model: 'claude-opus-5-6' })).answer).toMatchObject({ text: '', status: 'failed' });
    reply = (res) => anthropicEvents(res, 'Long', 'max_tokens');
    expect((await ask('z', { provider: 'anthropic', model: 'claude-opus-5-6' })).answer).toMatchObject({ text: 'Long', status: 'cut' });
  });

  it('asks nothing while AI assistance is off or the provider is not set up', async () => {
    await expect(ask('x', { provider: 'gemini', model: 'gemini-x' })).rejects.toThrow('No API key is saved');
    await expect(ask('  ')).rejects.toThrow('Enter a message');
    settings.save({ enabled: false, provider: 'openai', model: 'gpt-x', sendBodies: true, confirmSend: true });
    await expect(ask('x')).rejects.toThrow('not set up');
    expect(seen).toHaveLength(0);
    expect(chats.list('')).toEqual([]);
  });

  it('lists, searches, renames and deletes', async () => {
    await ask('Yavaş sorgu nasıl hızlanır');
    reply = answerWith('Use an index');
    await ask('Second question', {}, { id: OTHER });
    expect(chats.list('').map((chat) => chat.id)).toEqual([OTHER, CHAT]);
    expect(chats.list('YAVAS hizlanir').map((chat) => chat.id)).toEqual([CHAT]);
    expect(chats.list('an INDEX').map((chat) => chat.id)).toEqual([OTHER]);
    expect(chats.list('100%')).toEqual([]);
    expect(chats.rename(CHAT, ' Tuning ').title).toBe('Tuning');
    expect(chats.list('tuning')).toHaveLength(1);
    chats.delete(CHAT);
    expect(() => chats.get(CHAT)).toThrow('Chat not found');
    expect(chats.list('')).toHaveLength(1);
  });

  it('sends alternating turns', () => {
    const message = (role: 'user' | 'assistant', text: string) => ({ role, text, attachments: [] }) as unknown as AiChatMessage;
    expect(toTurns([message('user', 'a'), message('assistant', ''), message('user', 'b'), message('assistant', 'c'), message('user', 'd')])).toEqual([
      { role: 'user', text: 'a\n\nb' },
      { role: 'assistant', text: 'c' },
      { role: 'user', text: 'd' },
    ]);
  });
});
