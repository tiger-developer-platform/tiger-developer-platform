import * as fs from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import type { CredentialService } from '../../core/credentials/credential.service';
import { StorageService } from '../../core/storage/storage.service';
import { HttpProxyService } from '../http/proxy/http-proxy.service';
import { AiService } from './ai.service';
import type { CopilotService } from './copilot/copilot.service';
import { AiSettingsService } from './ai-settings.service';
import type { SaveAiSettingsPayload } from '@tiger-developer-platform/contracts';
import { parseFix } from './request-fix';

const FIX = {
  fault: 'request',
  summary: 'The Accept header is missing.',
  explanation: 'The server answered 406.',
  changes: [{ kind: 'header', action: 'set', name: 'Accept', value: 'application/json', reason: 'The API only returns JSON.' }],
  nextSteps: '',
};

describe('AiService', () => {
  let directory: string;
  let storage: StorageService;
  let settings: AiSettingsService;
  let ai: AiService;
  let proxy: HttpProxyService;
  let server: Server;
  let seen: Array<{ path: string; headers: IncomingHttpHeaders; body: Record<string, unknown> }>;
  type Answer = { status: number; body: unknown } | null;
  /** An answer for every call, or one chosen by the call. */
  let answer: Answer | ((path: string, body: Record<string, unknown>) => Answer);
  const environment = { ...process.env };
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;
  const saved: SaveAiSettingsPayload = { enabled: true, provider: 'anthropic', model: 'claude-opus-5-6', sendBodies: true, confirmSend: true };
  const message = (stop_reason: string, text = JSON.stringify(FIX)) => ({
    status: 200,
    body: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-6',
      content: [{ type: 'text', text }],
      stop_reason,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk: Buffer) => (body += chunk.toString()));
      req.on('end', () => {
        seen.push({ path: req.url ?? '', headers: req.headers, body: body ? (JSON.parse(body) as Record<string, unknown>) : {} });
        const reply = typeof answer === 'function' ? answer(req.url ?? '', seen.at(-1)!.body) : answer;
        // null: never answers.
        if (!reply) return;
        res.writeHead(reply.status, { 'content-type': 'application/json', 'x-should-retry': 'false' });
        res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-ai-'));
    process.env.TIGER_DATA_DIR = directory;
    process.env.TIGER_AI_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.ANTHROPIC_AUTH_TOKEN = 'token-of-another-tool';
    secrets.clear();
    seen = [];
    answer = message('end_turn');
    storage = new StorageService();
    storage.onModuleInit();
    settings = new AiSettingsService(storage, credentials);
    proxy = new HttpProxyService(storage, credentials);
    ai = new AiService(settings, proxy, { client: (model: string) => ({ ask: () => Promise.resolve({ text: JSON.stringify(FIX), model, inputTokens: 1, outputTokens: 1 }) }) } as unknown as CopilotService);
  });

  afterEach(() => {
    proxy.onModuleDestroy();
    storage.onModuleDestroy();
    fs.rmSync(directory, { recursive: true, force: true });
    process.env = { ...environment };
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const fix = (signal = new AbortController().signal) => {
    const { provider, providers } = settings.get();
    return ai.fixRequest({ context: 'GET /x answered 406', provider, model: providers.find((item) => item.id === provider)!.model }, signal);
  };
  const provider = (id: string) => settings.get().providers.find((item) => item.id === id)!;

  it('needs neither a key nor an address for GitHub Copilot', async () => {
    expect(provider('copilot')).toMatchObject({ needsKey: false, needsSignIn: true, editableUrl: false });
    settings.save({ ...saved, provider: 'copilot', model: 'some-model' });
    expect(settings.get()).toMatchObject({ provider: 'copilot', ready: true });
    expect(await fix()).toMatchObject({ model: 'some-model', summary: FIX.summary });
  });

  it('is off by default and sends nothing until it is turned on', async () => {
    expect(settings.get()).toMatchObject({ enabled: false, provider: 'anthropic', ready: false, confirmSend: true });
    expect(provider('anthropic')).toMatchObject({ hasKey: false, model: 'claude-opus-5-6' });
    await expect(fix()).rejects.toThrow('not set up');
    settings.save({ ...saved, enabled: false, apiKey: 'sk-test' });
    await expect(fix()).rejects.toThrow('not set up');
    expect(seen).toHaveLength(0);
  });

  it('keeps the key in the credential store only', () => {
    expect(() => settings.save(saved)).toThrow('Enter an API key');
    const next = settings.save({ ...saved, apiKey: ' sk-test ' });
    expect(next.ready).toBe(true);
    expect(JSON.stringify(next)).not.toContain('sk-test');
    expect([...secrets.values()]).toEqual(['sk-test']);
    expect(JSON.stringify(storage.getDatabase().prepare('SELECT * FROM ai_settings').all())).not.toContain('sk-test');
    expect(settings.save(saved).ready).toBe(true);
    expect(() => settings.save({ ...saved, apiKey: '' })).toThrow('Enter an API key');
    settings.save({ ...saved, enabled: false, apiKey: '' });
    expect(provider('anthropic').hasKey).toBe(false);
  });

  it('refuses unknown models and keys with spaces', () => {
    expect(() => settings.save({ ...saved, model: 'other', apiKey: 'k' })).toThrow('listed models');
    expect(() => settings.save({ ...saved, apiKey: 'my key' })).toThrow('Paste only the key');
  });

  it('returns the proposed changes, using only the saved key', async () => {
    settings.save({ ...saved, apiKey: 'sk-test' });
    await expect(fix()).resolves.toEqual({ ...FIX, model: 'claude-opus-5-6', inputTokens: 10, outputTokens: 5 });
    expect(seen[0].path).toContain('/v1/messages');
    expect(seen[0].headers.authorization).toBe('Bearer sk-test');
    expect(seen[0].body).toMatchObject({ model: 'claude-opus-5-6', fallbacks: 'default', messages: [{ role: 'user', content: 'GET /x answered 406' }] });
  });

  it('asks for no fallback on models without one', async () => {
    settings.save({ ...saved, model: 'claude-haiku-5-5', apiKey: 'sk-test' });
    await fix();
    expect(seen[0].body).not.toHaveProperty('fallbacks');
  });

  it.each([
    ['refusal', 'declined'],
    ['max_tokens', 'did not finish'],
    ['schema_enforcement_failed', 'did not finish'],
  ])('does not use an answer that stopped with %s', async (reason, expected) => {
    settings.save({ ...saved, apiKey: 'sk-test' });
    answer = message(reason);
    await expect(fix()).rejects.toThrow(expected);
  });

  it('explains API errors', async () => {
    settings.save({ ...saved, apiKey: 'sk-test' });
    const error = (status: number, type: string, text: string) => ({ status, body: { type: 'error', error: { type, message: text } } });
    answer = error(401, 'authentication_error', 'invalid x-api-key');
    await expect(fix()).rejects.toThrow('did not accept the API key');
    answer = error(429, 'rate_limit_error', 'slow down');
    await expect(fix()).rejects.toThrow('spend limit at Anthropic');
    answer = error(400, 'invalid_request_error', 'Your credit balance is too low');
    await expect(fix()).rejects.toThrow('Your credit balance is too low');
    answer = message('end_turn', 'not json');
    await expect(fix()).rejects.toThrow('could not be read');
  });

  it('stops when the caller cancels', async () => {
    settings.save({ ...saved, apiKey: 'sk-test' });
    answer = null;
    const cancel = new AbortController();
    const pending = fix(cancel.signal);
    setTimeout(() => cancel.abort(), 50);
    await expect(pending).rejects.toThrow('Cancelled');
  });

  it('tests a typed key without saving it', async () => {
    answer = { status: 200, body: { id: 'claude-opus-5-6', type: 'model' } };
    await ai.test({ ...saved, apiKey: 'typed' });
    expect(seen[0].path).toBe('/v1/models/claude-opus-5-6');
    expect(seen[0].headers.authorization).toBe('Bearer typed');
    expect(provider('anthropic').hasKey).toBe(false);
  });

  describe('OpenAI-compatible providers', () => {
    const openai: SaveAiSettingsPayload = { ...saved, provider: 'openai', model: 'gpt-x', apiKey: 'sk-openai' };
    const completion = (content: unknown = JSON.stringify(FIX), finish_reason = 'stop') => ({
      status: 200,
      body: { model: 'gpt-x-1', choices: [{ message: { content }, finish_reason }], usage: { prompt_tokens: 7, completion_tokens: 3 } },
    });

    beforeEach(() => {
      answer = completion();
    });

    it('sends the report with that provider\'s key and a schema for the answer', async () => {
      settings.save({ ...saved, apiKey: 'sk-claude' });
      settings.save(openai);
      await expect(fix()).resolves.toEqual({ ...FIX, model: 'gpt-x-1', inputTokens: 7, outputTokens: 3 });
      expect(seen).toHaveLength(1);
      expect(seen[0].path).toBe('/chat/completions');
      expect(seen[0].headers.authorization).toBe('Bearer sk-openai');
      expect(seen[0].body).toMatchObject({ model: 'gpt-x', response_format: { type: 'json_schema', json_schema: { strict: true } } });
    });

    it('keeps the key, model and address of each provider', () => {
      settings.save({ ...saved, model: 'claude-haiku-5-5', apiKey: 'sk-claude' });
      settings.save(openai);
      expect(settings.get()).toMatchObject({ provider: 'openai', ready: true });
      expect(provider('anthropic')).toMatchObject({ hasKey: true, model: 'claude-haiku-5-5' });
      expect(provider('gemini')).toMatchObject({ hasKey: false, model: '' });
      expect(() => settings.save({ ...saved, provider: 'gemini', model: 'g' })).toThrow('Enter an API key');
      expect(() => settings.save({ ...openai, model: ' ' })).toThrow('Choose a model');
    });

    it('asks with less structure when the model does not support it', async () => {
      settings.save(openai);
      answer = (_path, body) => {
        const type = (body.response_format as { type: string } | undefined)?.type;
        if (type === 'json_schema') return { status: 400, body: { error: { message: "'response_format' of type 'json_schema' is not supported" } } };
        if (type === 'json_object') return { status: 422, body: { detail: 'json_object is not available' } };
        return completion(`<think>{ hmm }</think>Here it is:\n\`\`\`json\n${JSON.stringify(FIX)}\n\`\`\``);
      };
      await expect(fix()).resolves.toMatchObject(FIX);
      expect(seen).toHaveLength(3);
    });

    it('starts with plain JSON for a provider without schemas', async () => {
      settings.save({ ...openai, provider: 'deepseek' });
      await fix();
      expect(seen[0].body.response_format).toEqual({ type: 'json_object' });
    });

    it('reads answers sent in parts', async () => {
      settings.save(openai);
      answer = completion([{ type: 'thinking', thinking: [] }, { type: 'text', text: JSON.stringify(FIX) }]);
      await expect(fix()).resolves.toMatchObject(FIX);
    });

    it('explains the errors of different providers, without the key', async () => {
      settings.save(openai);
      const cases: Array<[number, unknown, string]> = [
        [401, { error: { message: 'Incorrect API key provided' } }, 'did not accept the API key'],
        [400, [{ error: { message: 'Please pass a valid API key' } }], 'did not accept the API key'],
        [400, { code: 'x', error: 'Incorrect API key provided.' }, 'did not accept the API key'],
        [429, { error: { message: 'You exceeded your current quota' } }, 'exceeded your current quota'],
        [402, { error: { message: 'Insufficient balance' } }, 'Insufficient balance'],
        [404, { error: { message: 'No such model' } }, 'does not offer the chosen model'],
        [500, { error: { message: 'key sk-openai broke' } }, 'key ••• broke'],
        [200, { error: { message: 'Upstream failed', code: 502 } }, 'Upstream failed'],
      ];
      for (const [status, body, expected] of cases) {
        answer = { status, body };
        await expect(fix()).rejects.toThrow(expected);
      }
      answer = completion('', 'length');
      await expect(fix()).rejects.toThrow('did not finish');
      answer = completion('', 'content_filter');
      await expect(fix()).rejects.toThrow('declined');
      answer = completion('no idea');
      await expect(fix()).rejects.toThrow('could not be read');
    });

    it('stops when the caller cancels', async () => {
      settings.save(openai);
      answer = null;
      const cancel = new AbortController();
      setTimeout(() => cancel.abort(), 50);
      await expect(fix(cancel.signal)).rejects.toThrow('Cancelled');
    });

    it('lists the chat models, newest first, and checks the chosen one', async () => {
      answer = { status: 200, body: { data: [{ id: 'old', created: 1 }, { id: 'text-embedding-3', created: 9 }, { id: 'models/new', created: 5 }] } };
      await expect(ai.models({ ...openai, model: '' })).resolves.toEqual([
        { id: 'new', label: 'new', hint: '' },
        { id: 'old', label: 'old', hint: '' },
      ]);
      await ai.test({ ...openai, model: 'new' });
      await expect(ai.test(openai)).rejects.toThrow('does not offer the chosen model');
      expect(provider('openai').hasKey).toBe(false);
    });

    it('checks an OpenRouter key apart, since its model list is public', async () => {
      answer = (path) => (path === '/key' ? { status: 401, body: { error: { message: 'No' } } } : { status: 200, body: { data: [{ id: 'gpt-x' }] } });
      await expect(ai.test({ ...openai, provider: 'openrouter' })).rejects.toThrow('did not accept the API key');
    });

    it('calls a server of the user, with no key if it needs none', async () => {
      const own = { ...openai, provider: 'custom' as const, apiKey: undefined, baseUrl: `${process.env.TIGER_AI_BASE_URL}/v1/chat/completions/` };
      delete process.env.TIGER_AI_BASE_URL;
      expect(() => settings.save({ ...own, baseUrl: '' })).toThrow('Enter the address');
      expect(() => settings.save({ ...own, baseUrl: 'file:///x' })).toThrow('http://');
      settings.save(own);
      await fix();
      expect(seen[0].path).toBe('/v1/chat/completions');
      expect(seen[0].headers).not.toHaveProperty('authorization');
    });

    it('does not send a saved key to another address', () => {
      const own = { ...openai, provider: 'custom' as const, baseUrl: 'https://one.example/v1' };
      settings.save(own);
      expect(settings.connection({ ...own, apiKey: undefined, baseUrl: 'https://one.example/v2' }).key).toBe('sk-openai');
      expect(settings.connection({ ...own, apiKey: undefined, baseUrl: 'https://two.example/v1' }).key).toBeNull();
      settings.save({ ...own, apiKey: undefined, baseUrl: 'https://two.example/v1' });
      expect(provider('custom').hasKey).toBe(false);
    });

    it('does not send a report to a provider the user was not shown', async () => {
      settings.save(openai);
      await expect(ai.fixRequest({ context: 'x', provider: 'anthropic', model: 'claude-opus-5-6' }, new AbortController().signal)).rejects.toThrow('settings changed');
      expect(seen).toHaveLength(0);
    });
  });

  it('drops changes of unknown kinds', () => {
    expect(parseFix(JSON.stringify({ ...FIX, fault: 'x', changes: [{ kind: 'insecure' }, ...FIX.changes] }))).toEqual({ ...FIX, fault: 'unknown' });
  });
});
