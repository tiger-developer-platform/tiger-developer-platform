import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpProxyService } from '../../http/proxy/http-proxy.service';
import { CopilotRuntimeService, RUNTIME_PACKAGES, RUNTIME_VERSION } from './copilot-runtime.service';
import { CopilotService, plainMessage, runtimeEnvironment } from './copilot.service';

const platform = `${process.platform}-${process.arch}`;
const published = RUNTIME_PACKAGES[platform];

/** Stands in for the SDK's client: what it was asked, and what it answers. */
function fakeSdk() {
  const calls: string[] = [];
  const state = {
    calls,
    options: null as Record<string, any> | null,
    session: null as Record<string, any> | null,
    signedIn: true,
    onText: (_text: string): void => undefined,
    steps: [] as Array<Record<string, unknown>>,
    send: (_options: Record<string, unknown>): Promise<unknown> => Promise.resolve({ data: { content: '{"ok":true}' } }),
  };
  class CopilotClient {
    constructor(options: Record<string, any>) {
      state.options = options;
    }
    start = async () => void calls.push('start');
    stop = async () => void calls.push('stop');
    ping = async () => ({});
    getAuthStatus = async () => (state.signedIn ? { isAuthenticated: true, login: 'octocat', host: 'https://github.com' } : { isAuthenticated: false });
    listModels = async () => {
      if (!state.signedIn) throw new Error('Not authenticated. Please authenticate first.');
      return [
        { id: 'a', name: 'Model A' },
        { id: 'b', name: 'Model B', policy: { state: 'disabled' } },
      ];
    };
    deleteSession = async (id: string) => void calls.push(`delete ${id}`);
    createSession = async (config: Record<string, any>) => {
      state.session = config;
      return {
        sessionId: 's1',
        rpc: { options: { update: async (patch: unknown) => void calls.push(`update ${JSON.stringify(patch)}`) } },
        on: (name: string, listener: (event: unknown) => void) => {
          if (name === 'assistant.usage') listener({ data: { model: 'a-1', inputTokens: 7, outputTokens: 3 } });
          else state.onText = (text) => listener({ data: { deltaContent: text } });
        },
        abort: async () => void calls.push('abort'),
        sendAndWait: (options: Record<string, unknown>) => state.send(options),
      };
    };
    rpc = {
      account: {
        authenticate: {
          begin: async (request: Record<string, unknown>) => {
            calls.push(`begin ${JSON.stringify(request)}`);
            return { flowId: 'f1' };
          },
          advance: async () => state.steps.shift() ?? new Promise(() => undefined),
          cancel: async () => void calls.push('cancel'),
        },
        logoutCurrent: async () => state.signedIn,
      },
    };
  }
  return { state, sdk: { CopilotClient, RuntimeConnection: { forSpawnedStdio: (options: unknown) => options } } as never };
}

describe('GitHub Copilot', () => {
  let directory: string;
  let storage: StorageService;
  let proxy: HttpProxyService;
  let runtime: CopilotRuntimeService;
  let copilot: CopilotService;
  let fake: ReturnType<typeof fakeSdk>['state'];
  let server: Server;
  let archive: Buffer;
  let asked: string[];
  /** Sends only half of the file and keeps the connection open. */
  let stall: boolean;
  const environment = { ...process.env };
  const credentials = { saveSecret: () => undefined, getSecret: () => null, deleteSecret: () => undefined } as unknown as CredentialService;
  const registry = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/npm/`;
  const until = async (condition: () => boolean) => {
    for (let i = 0; i < 500 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(condition()).toBe(true);
  };
  const settled = () => until(() => !['downloading', 'unpacking'].includes(runtime.status().state));
  const install = async () => {
    runtime.start(registry());
    await settled();
  };

  beforeAll(async () => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-copilot-src-'));
    const folder = path.join(source, 'package', 'prebuilds', platform);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, process.platform === 'win32' ? 'copilot-runtime.exe' : 'copilot-runtime'), 'program');
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-czf', 'runtime.tgz', 'package'], { cwd: source });
    archive = fs.readFileSync(path.join(source, 'runtime.tgz'));
    fs.rmSync(source, { recursive: true, force: true });
    server = createServer((req, res) => {
      asked.push(req.url ?? '');
      res.writeHead(200, { 'content-length': archive.length });
      if (stall) res.write(archive.subarray(0, archive.length / 2));
      else res.end(archive);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-copilot-'));
    process.env.TIGER_DATA_DIR = directory;
    RUNTIME_PACKAGES[platform] = createHash('sha512').update(archive).digest('base64');
    asked = [];
    stall = false;
    storage = new StorageService();
    storage.onModuleInit();
    proxy = new HttpProxyService(storage, credentials);
    runtime = new CopilotRuntimeService(storage, proxy);
    copilot = new CopilotService(runtime, proxy);
    const { state, sdk } = fakeSdk();
    fake = state;
    copilot.loadSdk = () => Promise.resolve(sdk);
  });

  afterEach(async () => {
    await copilot.onModuleDestroy();
    await runtime.onModuleDestroy();
    proxy.onModuleDestroy();
    storage.onModuleDestroy();
    fs.rmSync(directory, { recursive: true, force: true });
    process.env = { ...environment };
    if (published) RUNTIME_PACKAGES[platform] = published;
    else delete RUNTIME_PACKAGES[platform];
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  describe('component', () => {
    it('has the version of the SDK', () => {
      const { dependencies } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> };
      expect(dependencies['@microsoft/copilot-sdk']).toBe(RUNTIME_VERSION);
    });

    it('is downloaded only when asked for, and can be removed', async () => {
      expect((await copilot.status()).runtime.state).toBe('missing');
      await expect(copilot.client('a').models()).rejects.toThrow('Download');
      expect(asked).toEqual([]);
      await install();
      expect(asked).toEqual([`/npm/@microsoft/copilot-sdk-${platform}/-/copilot-sdk-${platform}-${RUNTIME_VERSION}.tgz`]);
      expect(runtime.status()).toMatchObject({ state: 'ready', error: null });
      expect(fs.readFileSync(runtime.executable()!, 'utf8')).toBe('program');
      expect(fs.readdirSync(runtime.folder)).toHaveLength(1);
      await copilot.removeRuntime();
      expect(runtime.status().state).toBe('missing');
      expect(fs.existsSync(runtime.folder)).toBe(false);
    });

    it('asks for an update when only another version is there', async () => {
      expect(runtime.status().outdated).toBe(false);
      fs.mkdirSync(path.join(runtime.folder, `runtime-1.0.0-${platform}`), { recursive: true });
      expect(runtime.status()).toMatchObject({ state: 'missing', outdated: true });
      await expect(copilot.client('a').models()).rejects.toThrow('newer');
      await install();
      expect(runtime.status()).toMatchObject({ state: 'ready', outdated: false });
      expect(fs.readdirSync(runtime.folder)).toEqual([`runtime-${RUNTIME_VERSION}-${platform}`]);
    });

    it('refuses a file that is not the published one', async () => {
      RUNTIME_PACKAGES[platform] = 'another';
      await install();
      expect(runtime.status()).toMatchObject({ state: 'missing', error: expect.stringContaining('checksum') as string });
      expect(fs.readdirSync(runtime.folder)).toEqual([]);
    });

    it('leaves nothing behind when it is cancelled', async () => {
      stall = true;
      runtime.start(registry());
      await until(() => runtime.status().received > 0);
      expect(runtime.status()).toMatchObject({ state: 'downloading', total: archive.length });
      await runtime.cancel();
      expect(runtime.status()).toMatchObject({ state: 'missing', error: null });
      expect(fs.readdirSync(runtime.folder)).toEqual([]);
    });

    it('takes only a plain registry address', () => {
      for (const address of ['nexus', 'file:///c:/x', 'https://user:pw@nexus.example.com']) expect(() => runtime.start(address)).toThrow();
    });
  });

  describe('sign-in', () => {
    const code = { kind: 'device-code', userCode: 'AB-12', verificationUri: 'https://github.com/login/device' };
    beforeEach(install);

    it('shows the code, then the account', async () => {
      fake.steps = [code];
      await copilot.startSignIn('acme.ghe.com');
      expect(fake.calls).toContain('begin {"kind":"gitHubEnterpriseCloud","host":"acme.ghe.com","method":"device-code"}');
      expect(await copilot.status()).toMatchObject({ account: null, signIn: { userCode: 'AB-12' } });
      await copilot.cancelSignIn();
      expect(fake.calls).toContain('cancel');

      fake.steps = [code, code, { kind: 'completed', account: {} }];
      await copilot.startSignIn();
      await until(() => fake.calls.includes('stop'));
      expect(await copilot.status()).toMatchObject({ account: { login: 'octocat', host: 'github.com' }, signIn: null, error: null });
    });

    it('tells why it failed, and never stores a token in a plain file', async () => {
      fake.signedIn = false;
      for (const [step, text] of [
        [{ kind: 'failed', reason: 'denied', message: 'Access was denied.' }, 'Access was denied.'],
        [{ kind: 'plaintext-consent-required' }, 'credential store'],
      ] as const) {
        fake.steps = [code, step];
        await copilot.startSignIn();
        let status = await copilot.status();
        for (let i = 0; i < 200 && status.signIn; i++) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          status = await copilot.status();
        }
        expect(status).toMatchObject({ account: null, signIn: null, error: expect.stringContaining(text) as string });
      }
    });
  });

  describe('questions', () => {
    const question = { system: 'SYSTEM', user: 'USER', schema: { type: 'object' } } as never;
    const ask = (signal = new AbortController().signal) => copilot.client('a').ask(question, signal);
    beforeEach(install);

    it('lists the models the organization allows', async () => {
      expect(await copilot.client('').models()).toEqual([{ id: 'a', label: 'Model A', hint: '' }]);
      await expect(copilot.client('b').test()).rejects.toThrow();
      fake.signedIn = false;
      await expect(copilot.client('a').models()).rejects.toThrow('Sign in to GitHub');
    });

    it('gives the runtime no tools and deletes the conversation', async () => {
      expect(await ask()).toEqual({ text: '{"ok":true}', model: 'a-1', inputTokens: 7, outputTokens: 3 });
      // "empty" cuts the runtime off from the credential store, so no sign-in could be saved.
      expect(fake.options).toMatchObject({ mode: 'coding-agent' });
      expect(fake.session).toMatchObject({ model: 'a', tools: { availableTools: [] }, mcp: { disabledServers: ['github-mcp-server'] }, skills: { enabled: false }, state: { memory: { enabled: false } } });
      expect(fake.calls).toContain('update {"plugins":{"installed":[]}}');
      expect(fake.session!.permissions.onRequest()).toEqual({ kind: 'reject' });
      expect(fake.calls).toContain('delete s1');
    });

    it('asks again without a schema when the model has no support for it', async () => {
      const sent: unknown[] = [];
      fake.send = (options) => {
        sent.push(options.responseSchema);
        return options.responseSchema ? Promise.reject(new Error('response_format is not supported')) : Promise.resolve({ data: { content: '{}' } });
      };
      expect((await ask()).text).toBe('{}');
      expect(sent).toEqual([{ type: 'object' }, undefined]);
    });

    it('explains a refusal, and can be cancelled', async () => {
      fake.send = () => Promise.reject(new Error('403 Forbidden'));
      await expect(ask()).rejects.toThrow('Copilot CLI');
      const cancel = new AbortController();
      fake.send = () => new Promise((_resolve, reject) => cancel.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      const answer = ask(cancel.signal);
      setTimeout(() => cancel.abort(), 20);
      await expect(answer).rejects.toThrow(/cancel/i);
      expect(fake.calls).toContain('abort');
    });

    it('streams in a chat, with the conversation in the prompt', async () => {
      let prompt = '';
      fake.send = (options) => {
        prompt = String(options.prompt);
        fake.onText('Hel');
        fake.onText('lo');
        return Promise.resolve({ data: { content: 'Hello' } });
      };
      const parts: string[] = [];
      const turns = [
        { role: 'user' as const, text: 'one' },
        { role: 'assistant' as const, text: 'two' },
        { role: 'user' as const, text: 'three' },
      ];
      expect(await copilot.client('a').chat({ system: 'SYSTEM', turns }, new AbortController().signal, (text) => parts.push(text))).toEqual({
        end: 'done',
        model: 'a-1',
        inputTokens: 7,
        outputTokens: 3,
      });
      expect(parts).toEqual(['Hel', 'lo']);
      expect(prompt).toBe('<conversation_so_far>\n<user>\none\n</user>\n<assistant>\ntwo\n</assistant>\n</conversation_so_far>\n\nthree');
      expect(fake.session).toMatchObject({ events: { streaming: true }, systemMessage: { content: 'SYSTEM' }, tools: { availableTools: [] } });
      expect(fake.calls).toContain('delete s1');
    });

    it("gives the session only the chat's tools", async () => {
      const run = (name: string, input: unknown) => Promise.resolve({ text: `${name} ${JSON.stringify(input)}`, failed: false });
      const tools = { list: [{ name: 'Local__echo', description: 'Echo', schema: { type: 'object' } }], run };
      await copilot.client('a').chat({ system: '', turns: [{ role: 'user', text: 'one' }], tools }, new AbortController().signal, () => {});
      expect(fake.session!.tools).toMatchObject({ availableTools: ['custom:Local__echo'], definitions: [{ name: 'Local__echo', skipPermission: true }] });
      expect(await fake.session!.tools.definitions[0].handler({ a: 1 })).toEqual({ textResultForLlm: 'Local__echo {"a":1}', resultType: 'success' });
    });

    it('sends the images of the conversation', async () => {
      let sent: unknown;
      fake.send = ({ attachments }) => {
        sent = attachments;
        return Promise.resolve({ data: { content: 'Ok' } });
      };
      const turns = [{ role: 'user' as const, text: 'one', images: [{ mime: 'image/png' as const, data: 'aGk=' }] }];
      await copilot.client('a').chat({ system: '', turns }, new AbortController().signal, () => {});
      expect(sent).toEqual([{ type: 'blob', data: 'aGk=', mimeType: 'image/png' }]);
    });

    it("uses the HTTP client's proxy", async () => {
      await copilot.client('a').models();
      const resolve = (url: string) => fake.options!.network.resolveProxy({ url }) as Promise<string | undefined>;
      expect(await resolve('https://api.github.com')).toBeUndefined();
      proxy.save({ enabled: true, url: 'http://proxy.example:3128', username: '', bypass: ['internal.example'] });
      expect(await resolve('https://api.github.com')).toBe('PROXY proxy.example:3128');
      expect(await resolve('https://internal.example')).toBe('DIRECT');
    });
  });

  it('passes the added CAs on, and starts anew when they change', async () => {
    await install();
    let roots: string[] = [];
    proxy.addedRoots = () => [...roots];
    await copilot.client('a').models();
    expect(fake.options!.runtime.env.NODE_EXTRA_CA_CERTS).toBe(process.env.NODE_EXTRA_CA_CERTS);
    roots = ['PEM-A'];
    await copilot.client('a').models();
    await copilot.client('a').models();
    expect(fake.calls).toEqual(['start', 'stop', 'start']);
    expect(fs.readFileSync(fake.options!.runtime.env.NODE_EXTRA_CA_CERTS as string, 'utf8')).toContain('PEM-A');
  });

  it("shows the server's own words from a failed call", () => {
    const failed = (details: unknown) => plainMessage(`Request models.list failed with message: GenericFailure, ${JSON.stringify(details)}`);
    expect(failed({ kind: 'http', status: 403, statusText: 'Forbidden', body: '{"message":"Copilot CLI is off"}', headers: [] })).toBe('403 Copilot CLI is off');
    expect(failed({ kind: 'http', status: 502, statusText: 'Bad Gateway', body: '' })).toBe('502 Bad Gateway');
    expect(failed({ kind: 'parse', message: 'missing field', body: '{"policy":1}' })).toBe('missing field');
    expect(plainMessage('Timeout after 5 s')).toBe('Timeout after 5 s');
  });

  it('keeps secrets and settings of other tools from the runtime', () => {
    expect(runtimeEnvironment({ PATH: 'p', GH_TOKEN: 'x', GITHUB_TOKEN: 'x', NPM_TOKEN: 'x', OPENAI_API_KEY: 'x', NODE_OPTIONS: 'x', NODE_EXTRA_CA_CERTS: 'ca', TIGER_DATA_DIR: 'x' })).toEqual({
      PATH: 'p',
      NODE_EXTRA_CA_CERTS: 'ca',
      COPILOT_TELEMETRY_DISABLED: 'true',
    });
  });
});
