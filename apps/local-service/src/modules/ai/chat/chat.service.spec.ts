import * as fs from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import type { AiChatEvent, AiChatMessage, AiToolDecision, SendAiChatPayload } from '@tiger-developer-platform/contracts';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpProxyService } from '../../http/proxy/http-proxy.service';
import { AiService } from '../ai.service';
import { AiSettingsService } from '../ai-settings.service';
import type { CopilotService } from '../copilot/copilot.service';
import { McpService } from '../mcp/mcp.service';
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
  let mcp: McpService;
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
    mcp = new McpService(storage, proxy, credentials);
    chats = new ChatService(storage, settings, new AiService(settings, proxy, {} as CopilotService), mcp);
  });

  afterEach(async () => {
    chats.onModuleDestroy();
    await mcp.onModuleDestroy();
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
    const message = (role: 'user' | 'assistant', text: string) => ({ role, text, attachments: [], tools: [] }) as unknown as AiChatMessage;
    expect(toTurns([message('user', 'a'), message('assistant', ''), message('user', 'b'), message('assistant', 'c'), message('user', 'd')])).toEqual([
      { role: 'user', text: 'a\n\nb' },
      { role: 'assistant', text: 'c' },
      { role: 'user', text: 'd' },
    ]);
  });

  describe('with an MCP server', () => {
    let server: string;
    beforeEach(() => {
      const file = path.join(__dirname, '../mcp/test-server.mjs');
      server = mcp.create({ name: 'Local', transport: 'stdio', command: process.execPath, args: [file], url: '', values: [], enabled: true }).id;
    });

    const calls = (...parts: object[]) => ({ model: 'gpt-served', choices: [{ delta: { tool_calls: parts }, finish_reason: null }] });
    const FINISH = { choices: [{ delta: {}, finish_reason: 'tool_calls' }] };
    /** Asks for a tool first and answers with its result after that. */
    const callThenAnswer = (tool = 'Local__echo', input = '{"text":"hi"}') => {
      reply = (res, body) => {
        const result = body.messages.at(-1)!;
        if (result.role === 'tool') return answerWith(`Got ${result.content}`)(res);
        events(res, chunk('Let me look.'), calls({ index: 0, id: 'call_1', function: { name: tool, arguments: input.slice(0, 5) } }), calls({ index: 0, function: { arguments: input.slice(5) } }), FINISH, USAGE, '[DONE]');
        res.end();
      };
    };
    const decide = (decision: AiToolDecision) => (event: AiChatEvent) => {
      if (event.type === 'tool' && event.call.status === 'asking') chats.decide(CHAT, event.call.id, decision);
    };

    it('asks before a call, runs it and answers with the result', async () => {
      callThenAnswer();
      const { received, answer } = await ask('x', { mcpServers: [server] }, { onEvent: decide('allow') });
      expect(received.map((event) => (event.type === 'tool' ? event.call.status : event.type))).toEqual(['start', 'text', 'asking', 'running', 'done', 'text', 'end']);
      expect(answer).toMatchObject({ text: 'Let me look.\n\nGot echo: hi', status: 'done', inputTokens: 24, outputTokens: 6 });
      expect(answer.tools).toMatchObject([{ server: 'Local', tool: 'echo', input: '{\n  "text": "hi"\n}', status: 'done', result: 'echo: hi', position: 12 }]);
      expect(chats.get(CHAT).messages[1].tools).toEqual(answer.tools);
      expect(seen[0].tools).toHaveLength(5);
      expect(seen[0].messages[0].content).toContain('- You have tools.');
      expect(seen[1].messages.at(-2)).toMatchObject({ role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Local__echo', arguments: '{"text":"hi"}' } }] });
      expect(seen[1].messages.at(-1)).toEqual({ role: 'tool', tool_call_id: 'call_1', content: 'echo: hi' });

      // The next question knows the results, and has no tools unless they are chosen.
      reply = answerWith('Ok');
      await ask('y');
      expect(seen[2].messages.at(-1)!.content).toContain('echo: hi');
      expect(seen[2].tools).toBeUndefined();
      expect(seen[2].messages[0].content).toContain('You cannot run queries');
    });

    it('does not run a declined call', async () => {
      callThenAnswer('Local__exit', '{}');
      const { answer } = await ask('x', { mcpServers: [server] }, { onEvent: decide('decline') });
      expect(answer.tools).toMatchObject([{ status: 'declined', result: '' }]);
      expect(answer.text).toContain('The user declined this call');
    });

    it('asks once for a tool that is always allowed', async () => {
      callThenAnswer();
      await ask('x', { mcpServers: [server] }, { onEvent: decide('always') });
      const { received } = await ask('y', { mcpServers: [server] });
      expect(received.flatMap((event) => (event.type === 'tool' ? [event.call.status] : []))).toEqual(['running', 'done']);
      expect(mcp.policy(server, 'env.read')).toBe('ask');
    });

    describe('with several calls at once', () => {
      const callAll = (...names: string[]) => {
        reply = (res, body) => {
          if (body.messages.at(-1)!.role === 'tool') return answerWith('Done')(res);
          events(res, calls(...names.map((name, index) => ({ index, id: `c${index}`, function: { name: `Local__${name}`, arguments: '{"text":"hi","name":"HOME"}' } }))), FINISH, '[DONE]');
          res.end();
        };
      };
      /** Answers the first call that waits, once all of them do; the rest is answered one by one after it. */
      const answerFirst = async (decision: AiToolDecision, waiting: number, asked: string[] = []) => {
        const open = new Map<string, string>();
        const onEvent = (event: AiChatEvent) => {
          if (event.type !== 'tool') return;
          if (event.call.status !== 'asking') return void open.delete(event.call.id);
          asked.push(event.call.tool);
          open.set(event.call.id, event.call.tool);
          if (asked.length === waiting) setImmediate(() => chats.decide(CHAT, [...open.keys()][0], decision));
          if (asked.length === waiting) setTimeout(() => [...open.keys()].forEach((id) => chats.decide(CHAT, id, 'decline')), 300);
        };
        const { answer } = await ask('x', { mcpServers: [server] }, { onEvent });
        return answer.tools.map((call) => call.status);
      };

      it('lets all that only read run after one answer, and asks for the others', async () => {
        callAll('echo', 'echo', 'env_read', 'echo');
        expect(await answerFirst('chat', 4)).toEqual(['done', 'done', 'declined', 'done']);
        expect(mcp.policy(server, 'echo')).toBe('ask');
        // Later in this chat too, but not in another one.
        callAll('echo', 'echo');
        expect(await answerFirst('allow', 1)).toEqual(['done', 'done']);
        const { answer } = await ask('x', { mcpServers: [server] }, {
          id: OTHER,
          onEvent: (event) => {
            if (event.type === 'tool' && event.call.status === 'asking') chats.decide(OTHER, event.call.id, 'decline');
          },
        });
        expect(answer.tools).toMatchObject([{ status: 'declined', reads: true }, { status: 'declined' }]);
      });

      it('allows only this tool when the server does not say that it reads', async () => {
        callAll('env_read', 'fail', 'env_read');
        expect(await answerFirst('chat', 3)).toEqual(['done', 'declined', 'done']);
      });

      it('answers the waiting calls of a tool that is always allowed, and only this one with "allow"', async () => {
        callAll('echo', 'echo');
        expect(await answerFirst('allow', 2)).toEqual(['done', 'declined']);
        expect(await answerFirst('always', 2)).toEqual(['done', 'done']);
      });
    });

    it('stops while a call waits for the user or runs', async () => {
      callThenAnswer();
      let id = '';
      const onEvent = (event: AiChatEvent) => {
        if (event.type !== 'tool') return;
        id = event.call.id;
        chats.stop(CHAT);
      };
      const { answer } = await ask('x', { mcpServers: [server] }, { onEvent });
      expect(answer).toMatchObject({ status: 'stopped', tools: [{ status: 'stopped' }] });
      expect(() => chats.decide(CHAT, id, 'allow')).toThrow('no longer waits');
      mcp.setPolicy(server, 'wait', 'allow');
      callThenAnswer('Local__wait', '{}');
      expect((await ask('x', { mcpServers: [server] }, { onEvent })).answer).toMatchObject({ status: 'stopped', tools: [{ status: 'stopped' }] });
      expect(seen).toHaveLength(2);
    });

    it('tells the model about calls that cannot be made', async () => {
      callThenAnswer('Local__nothing');
      expect((await ask('x', { mcpServers: [server] })).answer.text).toContain('There is no tool named');
      callThenAnswer('Local__echo', '{"text":');
      expect((await ask('x', { mcpServers: [server] })).answer.text).toContain('not valid JSON');
    });

    it('does not ask the model when a server cannot be reached', async () => {
      const broken = mcp.create({ name: 'Gone', transport: 'stdio', command: 'no-such-program', args: [], url: '', values: [], enabled: true }).id;
      expect((await ask('x', { mcpServers: [broken] })).answer).toMatchObject({ status: 'failed', error: expect.stringContaining('was not found') as string });
      expect(seen).toHaveLength(0);
    });

    it('ends an answer that calls tools without end', async () => {
      mcp.setPolicy(server, 'echo', 'allow');
      reply = (res) => {
        events(res, calls({ index: 0, id: 'c', function: { name: 'Local__echo', arguments: '{}' } }), FINISH, '[DONE]');
        res.end();
      };
      expect((await ask('x', { mcpServers: [server] })).answer).toMatchObject({ status: 'failed', error: expect.stringContaining('rounds of tool calls') as string });
      expect(seen).toHaveLength(31);
    });

    it('calls tools with Anthropic, and leaves out the calls of a model that declined midway', async () => {
      mcp.setPolicy(server, 'echo', 'allow');
      const use = (id: string) => ({ type: 'tool_use', id, name: 'Local__echo', input: {} });
      reply = (res, body) => {
        if (body.messages.length > 1) return anthropicEvents(res, 'Done', 'end_turn');
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-served', content: [], stop_reason: null, usage: { input_tokens: 4, output_tokens: 0 } } });
        const blocks = [{ type: 'thinking', thinking: '', signature: 's' }, use('old'), { type: 'fallback', from: { model: 'a' }, to: { model: 'b' }, trigger: { type: 'refusal' } }, use('new')];
        blocks.forEach((content_block, index) => {
          send('content_block_start', { index, content_block });
          if (content_block.type === 'tool_use') send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: '{"text":"hi"}' } });
          send('content_block_stop', { index });
        });
        send('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } });
        send('message_stop', {});
        res.end();
      };
      const { answer } = await ask('x', { provider: 'anthropic', model: 'claude-opus-5-6', mcpServers: [server] });
      expect(answer).toMatchObject({ text: 'Done', status: 'done', tools: [{ status: 'done', result: 'echo: hi' }] });
      expect(seen[0].tools).toMatchObject([{ name: 'Local__echo', input_schema: { type: 'object' } }, {}, {}, {}, {}]);
      const [, turn, results] = seen[1].messages as unknown as Array<{ content: Array<Record<string, unknown>> }>;
      expect(turn.content.map((block) => block.id ?? block.type)).toEqual(['fallback', 'new']);
      expect(turn.content[1].input).toEqual({ text: 'hi' });
      expect(results.content).toMatchObject([{ type: 'tool_result', tool_use_id: 'new', content: 'echo: hi', is_error: false }]);
    });
  });

  (process.platform === 'win32' ? describe.skip : describe)('on this computer', () => {
    let folder: string;
    beforeEach(() => {
      process.env.SHELL = '/bin/sh';
      folder = path.join(fs.realpathSync(directory), 'work');
      fs.mkdirSync(folder);
    });

    /** Makes these calls at once, and then answers. */
    const callThenAnswer = (...calls: Array<[tool: string, input: object]>) => {
      reply = (res, body) => {
        if (body.messages.at(-1)!.role === 'tool') return answerWith('Done')(res);
        const tool_calls = calls.map(([tool, input], index) => ({ index, id: `c${index}`, function: { name: `computer__${tool}`, arguments: JSON.stringify(input) } }));
        events(res, { choices: [{ delta: { tool_calls }, finish_reason: 'tool_calls' }] }, '[DONE]');
        res.end();
      };
    };
    const askThere = (onEvent: (event: AiChatEvent) => void) => ask('x', { computer: { folder } }, { onEvent });
    const decide =
      (decision: AiToolDecision, asked: string[] = []) =>
      (event: AiChatEvent) => {
        if (event.type !== 'tool' || event.call.status !== 'asking') return;
        asked.push(event.call.tool);
        chats.decide(CHAT, event.call.id, decision);
      };
    const asking = (received: AiChatEvent[]) => received.filter((event) => event.type === 'tool' && event.call.status === 'asking').length;

    it('runs commands one after the other, each once it is allowed', async () => {
      callThenAnswer(['run_command', { command: 'mkdir made' }], ['run_command', { command: 'cd made && pwd' }]);
      const { received, answer } = await askThere(decide('allow'));
      expect(received.flatMap((event) => (event.type === 'tool' && !event.call.result ? [event.call.status] : []))).toEqual(['asking', 'running', 'asking', 'running']);
      expect(answer.tools).toMatchObject([
        { computer: true, server: 'This computer', tool: 'run_command', status: 'done', always: 'never', result: '[Exit code 0]' },
        { status: 'done', result: `${folder}/made\n\n[Exit code 0]` },
      ]);
      expect(seen[0].messages[0].content).toContain(`folder of this chat: ${folder}`);
      expect(seen[0].tools).toHaveLength(6);
    });

    it('does nothing that was declined, and asks for every command and change again', async () => {
      callThenAnswer(['run_command', { command: 'touch file' }]);
      expect((await askThere(decide('decline'))).answer.tools).toMatchObject([{ status: 'declined' }]);
      expect(fs.readdirSync(folder)).toEqual([]);
      // "always" stands for this one call only.
      const asked: string[] = [];
      callThenAnswer(['run_command', { command: 'true' }], ['write_file', { path: 'a', content: '1' }], ['run_command', { command: 'true' }], ['write_file', { path: 'a', content: '2' }]);
      await askThere(decide('always', asked));
      expect(asked).toHaveLength(4);
    });

    it('can read for the rest of the chat, but asks for hidden files and in another folder', async () => {
      fs.writeFileSync(path.join(folder, 'a'), 'text');
      fs.writeFileSync(path.join(folder, '.env'), 'KEY');
      callThenAnswer(['read_file', { path: 'a' }], ['read_file', { path: 'a' }]);
      expect(asking((await askThere(decide('always'))).received)).toBe(1);
      callThenAnswer(['read_file', { path: '.env' }]);
      expect(asking((await askThere(decide('allow'))).received)).toBe(1);
      const other = path.join(directory, 'other');
      fs.mkdirSync(other);
      fs.writeFileSync(path.join(other, 'a'), 'text');
      callThenAnswer(['read_file', { path: 'a' }]);
      expect(asking((await ask('x', { computer: { folder: other } }, { onEvent: decide('allow') })).received)).toBe(1);
    });

    it('does not ask for what cannot be done', async () => {
      callThenAnswer(['read_file', { path: '../studio.sqlite' }]);
      const { received, answer } = await askThere(decide('allow'));
      expect(asking(received)).toBe(0);
      expect(answer.tools).toMatchObject([{ status: 'failed', result: expect.stringContaining('outside of the folder') as string }]);
    });

    it('stops one command and goes on with the answer', async () => {
      callThenAnswer(['run_command', { command: 'echo started; sleep 30' }]);
      const { answer } = await askThere((event) => {
        decide('allow')(event);
        if (event.type === 'tool' && event.call.status === 'running' && event.call.result) chats.decide(CHAT, event.call.id, 'stop');
      });
      expect(answer).toMatchObject({ text: 'Done', status: 'done', tools: [{ status: 'stopped', result: 'started\n\n[Stopped by the user]' }] });
    });

    it('has no tools of the computer unless a folder is chosen, and says when it is gone', async () => {
      reply = answerWith('Ok');
      await ask('x');
      expect(seen[0].tools).toBeUndefined();
      expect(seen[0].messages[0].content).not.toContain('computer__');
      expect((await ask('x', { computer: { folder: path.join(folder, 'gone') } })).answer).toMatchObject({ status: 'failed', error: expect.stringContaining('was not found') as string });
    });
  });
});
