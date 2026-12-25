import { type ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { SaveMcpServerPayload } from '@tiger-developer-platform/contracts';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpProxyService } from '../../http/proxy/http-proxy.service';
import { joinPaths } from './login-path';
import { offerTools, RESULT_LIMIT, resultText } from './mcp-tools';
import { McpService } from './mcp.service';

const SERVER = path.join(__dirname, 'test-server.mjs');
const signal = () => new AbortController().signal;

describe('MCP servers', () => {
  let directory: string;
  let storage: StorageService;
  let proxy: HttpProxyService;
  let mcp: McpService;
  let remote: ChildProcess;
  let origin: string;
  const environment = { ...process.env };
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;

  const stdio = (patch: Partial<SaveMcpServerPayload> = {}): SaveMcpServerPayload => ({
    name: 'Local',
    transport: 'stdio',
    command: process.execPath,
    args: [SERVER],
    url: '',
    values: [],
    enabled: true,
    ...patch,
  });
  const http = (patch: Partial<SaveMcpServerPayload> = {}) =>
    stdio({ name: 'Remote', transport: 'http', command: '', args: [], url: `${origin}/mcp`, values: [{ name: 'Authorization', value: 'Bearer secret-token' }], ...patch });

  beforeAll(async () => {
    remote = spawn(process.execPath, [SERVER, 'http'], { stdio: ['ignore', 'pipe', 'inherit'] });
    origin = await new Promise((resolve) => remote.stdout!.once('data', (port: Buffer) => resolve(`http://127.0.0.1:${port.toString().trim()}`)));
  });
  afterAll(() => void remote.kill());

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-mcp-'));
    process.env.TIGER_DATA_DIR = directory;
    // Not the shell of whoever runs the tests.
    process.env.SHELL = '/bin/sh';
    process.env.TIGER_TEST_SECRET = 'of the app';
    storage = new StorageService();
    storage.onModuleInit();
    proxy = new HttpProxyService(storage, credentials);
    mcp = new McpService(storage, proxy, credentials);
  });
  afterEach(async () => {
    await mcp.onModuleDestroy();
    proxy.onModuleDestroy();
    storage.onModuleDestroy();
    fs.rmSync(directory, { recursive: true, force: true });
    process.env = { ...environment };
  });

  it('starts a program, reads its tools and calls them', async () => {
    const { id } = mcp.create(stdio({ values: [{ name: 'TOKEN', value: 'token-value' }] }));
    expect(mcp.list()).toMatchObject([{ state: 'off', valueNames: ['TOKEN'], tools: [] }]);
    const server = await mcp.connect(id);
    expect(server).toMatchObject({ state: 'connected', error: null });
    expect(server.tools[0]).toEqual({ name: 'echo', title: '', description: 'Says it again', readOnly: true });
    expect(await mcp.call(id, 'echo', { text: 'hi' }, signal())).toEqual({ text: 'echo: hi', failed: false });
    expect(await mcp.call(id, 'fail', {}, signal())).toEqual({ text: 'It broke', failed: true });
    expect(await mcp.call(id, 'env.read', { name: 'TOKEN' }, signal())).toEqual({ text: 'token-value', failed: false });
    // The app's own variables stay with the app.
    expect((await mcp.call(id, 'env.read', { name: 'TIGER_TEST_SECRET' }, signal())).text).toBe('undefined');
  });

  it('keeps values encrypted, never returns them and does not take them to another server', async () => {
    const { id } = mcp.create(http());
    const stored = JSON.stringify(storage.getDatabase().prepare('SELECT * FROM ai_mcp_servers').all());
    expect(stored + JSON.stringify(mcp.list())).not.toContain('secret-token');
    const kept = [{ name: 'Authorization' }];
    await mcp.update(id, http({ name: 'Renamed', url: `${origin}/other`, values: kept }));
    expect((await mcp.connect(id)).state).toBe('connected');
    await expect(mcp.update(id, http({ url: 'https://other.example/mcp', values: kept }))).rejects.toThrow('Enter the value of "Authorization" again');
    await expect(mcp.update(id, http({ url: 'https://user:pass@other.example/mcp' }))).rejects.toThrow('into a header');
    await expect(mcp.update(id, http({ url: 'file:///etc/passwd' }))).rejects.toThrow('must start with');
  });

  it('reaches a server over HTTP, and again when it forgot the session', async () => {
    const { id } = mcp.create(http());
    expect(await mcp.call(id, 'echo', { text: 'a' }, signal())).toEqual({ text: 'echo: a', failed: false });
    await fetch(`${origin}/forget`);
    expect(await mcp.call(id, 'echo', { text: 'b' }, signal())).toEqual({ text: 'echo: b', failed: false });
  });

  it('says why a server cannot be used, without the saved values', async () => {
    const missing = mcp.create(stdio({ name: 'Missing', command: 'no-such-program' }));
    await expect(mcp.connect(missing.id)).rejects.toThrow('"no-such-program" was not found');
    const broken = mcp.create(stdio({ name: 'Broken', args: [SERVER, 'broken'], values: [{ name: 'TOKEN', value: 'token-value' }] }));
    await expect(mcp.connect(broken.id)).rejects.toThrow('Missing setting, got •••');
    const refused = mcp.create(http({ values: [] }));
    await expect(mcp.connect(refused.id)).rejects.toThrow('did not accept the sign-in');
    expect(mcp.list().map(({ state }) => state)).toEqual(['failed', 'failed', 'failed']);
  });

  it('starts a program that ended again, and stops waiting for a call', async () => {
    const { id } = mcp.create(stdio());
    expect((await mcp.call(id, 'exit', {}, signal())).failed).toBe(true);
    expect((await mcp.call(id, 'echo', { text: 'c' }, signal())).text).toBe('echo: c');
    const stop = new AbortController();
    const waiting = mcp.call(id, 'wait', {}, stop.signal);
    setTimeout(() => stop.abort(), 50);
    await expect(waiting).rejects.toThrow('aborted');
  });

  it('offers the tools of the chosen servers that are on, and asks again after a change', async () => {
    const one = mcp.create(stdio());
    const off = mcp.create(stdio({ name: 'Off', enabled: false }));
    mcp.setPolicy(one.id, 'fail', 'off');
    mcp.setPolicy(one.id, 'echo', 'allow');
    const tools = await mcp.tools([one.id, off.id, one.id], signal());
    expect(tools.map(({ name }) => name)).toEqual(['Local__echo', 'Local__env_read', 'Local__wait', 'Local__exit']);
    expect(tools[0].schema).toEqual({ type: 'object', properties: { text: { type: 'string' } } });
    expect([mcp.policy(one.id, 'echo'), mcp.policy(one.id, 'constructor')]).toEqual(['allow', 'ask']);
    // Another program under this name was not allowed to run unasked.
    await mcp.update(one.id, stdio({ args: [SERVER, 'other'] }));
    expect([mcp.policy(one.id, 'echo'), mcp.policy(one.id, 'fail')]).toEqual(['ask', 'off']);
  });

  it('names tools for every provider', () => {
    const tool = (name: string) => ({ name, inputSchema: {} });
    const names = offerTools([
      { id: '1', name: 'Şirket API', tools: [tool('a.b'), tool('a_b'), tool('x'.repeat(100))] },
      { id: '2', name: 'Şirket API', tools: [tool('a.b')] },
    ]).map(({ name }) => name);
    expect(new Set(names).size).toBe(4);
    for (const name of names) expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('turns results into text', () => {
    expect(
      resultText({
        content: [
          { type: 'text', text: 'a' },
          { type: 'image', data: 'AAAA' },
          { type: 'resource', resource: { uri: 'file:///a', text: 'b' } },
        ],
      }),
    ).toBe('a\n\n[image not shown]\n\nb');
    expect(resultText({ content: [], structuredContent: { a: 1 } })).toBe('{\n  "a": 1\n}');
    expect(resultText({ content: [{ type: 'text', text: 'x'.repeat(RESULT_LIMIT + 5) }] })).toContain('[Cut: 5 more characters]');
    expect(joinPaths('/a:/b', '/b:/c', '')).toBe('/a:/b:/c');
  });
});
