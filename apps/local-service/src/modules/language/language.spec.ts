import type { LanguageEvent } from '@tiger-developer-platform/contracts';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import type { ProjectsService } from '../projects/projects.service';
import { sourceFolder } from './java-sources';
import { javaRuntimes } from './java.recipe';
import { encodeMessage, MessageReader, type RpcMessage } from './json-rpc';
import type { LanguageRecipe } from './language-recipe';
import { LanguageService } from './language.service';
import { applyChanges } from './text-changes';
import { typescriptRecipe } from './typescript.recipe';

const at = (line: number, character: number) => ({ line, character });
const until = async <T>(find: () => T | undefined | null | false): Promise<T> => {
  for (const end = Date.now() + 20_000; ; ) {
    const found = find();
    if (found) return found;
    if (Date.now() > end) throw new Error('It took too long.');
    await delay(10);
  }
};

describe('messages of a language server', () => {
  it('are put together from any pieces', () => {
    const messages: RpcMessage[] = [{ id: 1, method: 'ğüş' }, { id: 2, result: 'x'.repeat(5000) }, { method: 'end' }];
    const all = Buffer.concat(messages.map(encodeMessage));
    for (const size of [1, 7, 1000, all.length]) {
      const read: RpcMessage[] = [];
      const reader = new MessageReader((message) => read.push(message));
      for (let i = 0; i < all.length; i += size) reader.add(all.subarray(i, i + size));
      expect(read).toEqual(messages.map((message) => ({ jsonrpc: '2.0', ...message })));
    }
  });

  it('are found after other output', () => {
    const read: RpcMessage[] = [];
    new MessageReader((message) => read.push(message)).add(Buffer.concat([Buffer.from('Warning: old\r\n\r\n'), encodeMessage({ id: 1 })]));
    expect(read).toHaveLength(1);
  });
});

describe('changes of a text', () => {
  it('come one after the other', () => {
    const text = 'one\ntwo\nthree';
    expect(applyChanges(text, [{ range: { start: at(1, 0), end: at(1, 3) }, text: '2\n2b' }, { range: { start: at(2, 2), end: at(3, 1) }, text: '!' }])).toBe('one\n2\n2b!hree');
    expect(applyChanges(text, [{ text: 'new' }, { range: { start: at(0, 3), end: at(0, 3) }, text: 'er' }])).toBe('newer');
    expect(applyChanges(text, [{ range: { start: at(2, 5), end: at(9, 0) }, text: '.' }])).toBe(`${text}.`);
  });
});

describe('JDKs for the Java server', () => {
  const jdk = (version: string, home: string, complete = true) => ({ version, home, complete, vendor: '', managed: false });
  it('are named by release, one for each', () => {
    expect(javaRuntimes([jdk('21.0.2', '/21'), jdk('17.0.9', '/17a'), jdk('17.0.1', '/17b'), jdk('1.8.0_392', '/8'), jdk('11.0.1', '/jre', false)] as never, '/17b')).toEqual([
      { name: 'JavaSE-21', path: '/21' },
      { name: 'JavaSE-17', path: '/17b', default: true },
      { name: 'JavaSE-1.8', path: '/8' },
    ]);
  });
});

const PROJECT = '11111111-1111-4111-8111-111111111111';

describe('language servers', () => {
  let root: string;
  let service: LanguageService;
  let trusted = false;
  const fake = (patch: Partial<LanguageRecipe['type']> = {}): LanguageRecipe => ({
    type: { id: 'fake', name: 'Fake', extensions: { '.fake': 'fake' }, trust: null, ...patch },
    watch: /\.fake$/,
    launch: () => Promise.resolve({ command: { file: process.execPath, args: [path.join(__dirname, 'testing/fake-server.cjs')], cwd: root }, initializationOptions: { a: 1 }, settings: { fake: { size: 4 } } }),
  });
  const open = (...recipes: LanguageRecipe[]) => {
    service = new LanguageService({ folderOf: () => Promise.resolve(root), isTrusted: () => trusted, ids: () => [PROJECT] } as unknown as ProjectsService, recipes);
  };

  /** A window with its own request numbers. */
  const openWindow = (id: string, type = 'fake') => {
    const events: LanguageEvent[] = [];
    const server = { projectId: PROJECT, type };
    const leave = service.watch(id, { send: (event) => events.push(structuredClone(event)), end: () => undefined });
    const messages = () => events.flatMap((event) => (event.type === 'message' ? [event.message as RpcMessage] : []));
    let last = 0;
    const post = (...list: RpcMessage[]) => service.receive(id, server, list.map((message) => ({ document: 'doc', message })));
    return {
      events,
      leave,
      post,
      connect: () => service.connect(id, server),
      disconnect: () => service.disconnect(id, server),
      states: () => events.flatMap((event) => (event.type === 'state' ? [event.server] : [])),
      notify: (method: string, params: unknown) => post({ method, params }),
      request: async (method: string, params: unknown): Promise<RpcMessage> => {
        const number = ++last;
        post({ id: number, method, params });
        return until(() => messages().find((message) => message.id === number && !message.method));
      },
      diagnostics: () => messages().filter(({ method }) => method === 'textDocument/publishDiagnostics').map(({ params }) => params as { uri: string; version: number; diagnostics: Array<{ message: string }> }),
    };
  };
  const document = (uri: string, text: string, version = 0) => ({ textDocument: { uri, text, version, languageId: 'fake' } });
  const hover = (window: ReturnType<typeof openWindow>, uri: string) => window.request('textDocument/hover', { textDocument: { uri } }).then(({ result }) => result as { text: string | null; asked: unknown; open: number });

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'tiger language-')));
    trusted = false;
  });
  afterEach(async () => {
    await service?.onModuleDestroy();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('end at once when no window wants them, and start again after that', async () => {
    open(fake());
    const one = openWindow('one');
    const two = openWindow('two');
    const pid = async () => ((await one.request('initialize', {})).result as { pid: number }).pid;
    await one.connect();
    await two.connect();
    const first = await pid();
    await two.disconnect();
    expect(await pid()).toBe(first);
    const [, second] = await Promise.all([one.disconnect(), one.connect().then(pid)]);
    expect(second).not.toBe(first);
    expect(() => process.kill(first, 0)).toThrow();
  });

  it('answer what they ask, and are started once for all windows', async () => {
    open(fake());
    const [one, two] = [openWindow('one'), openWindow('two')];
    const [{ rootUri }] = await Promise.all([one.connect(), two.connect()]);
    expect(rootUri).toBe(pathToFileURL(root).href);
    const [first, second] = await Promise.all([one.request('initialize', {}), two.request('initialize', {})]);
    expect(first.result).toEqual(second.result);
    expect(first.result).toMatchObject({ options: { a: 1 }, capabilities: { hoverProvider: true } });
    one.notify('textDocument/didOpen', document(`${rootUri}/a.fake`, 'text'));
    expect(await hover(one, `${rootUri}/a.fake`)).toEqual({ text: 'text', asked: [4, null], open: 1 });
    expect(one.states().map(({ state }) => state)).toEqual(['starting', 'ready']);
  });

  it('see the text of the window that asks', async () => {
    open(fake());
    const [one, two] = [openWindow('one'), openWindow('two')];
    const { rootUri } = await one.connect();
    await two.connect();
    const uri = `${rootUri}/a.fake`;
    // Before it is ready.
    one.notify('textDocument/didOpen', document(uri, 'abc', 5));
    two.notify('textDocument/didOpen', document(uri, 'xyz', 9));
    one.notify('textDocument/didChange', { textDocument: { uri, version: 6 }, contentChanges: [{ range: { start: at(0, 1), end: at(0, 2) }, text: '-' }] });
    expect((await hover(two, uri)).text).toBe('xyz');
    expect((await hover(one, uri)).text).toBe('a-c');
    two.notify('textDocument/didChange', { textDocument: { uri, version: 10 }, contentChanges: [{ range: { start: at(0, 3), end: at(0, 3) }, text: '!' }] });
    await until(() => two.diagnostics().find(({ diagnostics }) => diagnostics[0].message === 'xyz!'));
    // Each window hears only of its own text, with its own version.
    expect(two.diagnostics().at(-1)).toMatchObject({ uri, version: 10 });
    expect(one.diagnostics().every(({ version, diagnostics }) => version === 6 && diagnostics[0].message === 'a-c')).toBe(true);
    two.leave();
    expect(await hover(one, uri)).toMatchObject({ text: 'a-c', open: 1 });
    one.notify('textDocument/didClose', { textDocument: { uri } });
    expect((await hover(one, uri)).open).toBe(0);
  });

  it('can be told that an answer is not needed', async () => {
    open(fake());
    const [one, two] = [openWindow('one'), openWindow('two')];
    await one.connect();
    await two.connect();
    await one.request('initialize', {});
    // The same number in both windows.
    const waits = [one, two].map((window) => window.request('wait', {}));
    await delay(50);
    two.notify('$/cancelRequest', { id: 1 });
    expect((await waits[1]).error?.code).toBe(-32800);
    one.notify('$/cancelRequest', { id: 2 });
    await waits[0];
  });

  it('are started again after a crash, with what is open, but not for ever', async () => {
    open(fake());
    const one = openWindow('one');
    const { rootUri } = await one.connect();
    const uri = `${rootUri}/a.fake`;
    one.notify('textDocument/didOpen', document(uri, 'kept'));
    for (let crash = 1; crash <= 2; crash++) {
      expect((await one.request('die', {})).error).toBeDefined();
      expect((await hover(one, uri)).text).toBe('kept');
    }
    await one.request('die', {});
    await until(() => one.states().at(-1)?.state === 'failed');
    expect((await one.request('textDocument/hover', { textDocument: { uri } })).error).toBeDefined();
    await service.restart({ projectId: PROJECT, type: 'fake' });
    expect((await hover(one, uri)).text).toBe('kept');
  });

  it('tell why they could not be started', async () => {
    open({ ...fake(), launch: () => Promise.resolve({ command: { file: process.execPath, args: ['-e', 'console.error("no memory"); process.exit(4)'], cwd: root }, initializationOptions: {}, settings: {} }) });
    const one = openWindow('one');
    await one.connect();
    expect((await one.request('initialize', {})).error?.message).toContain('no memory');
    expect((await until(() => one.states().find(({ state }) => state === 'failed'))).error).toContain('ended with code 4');
  });

  it('read a project only when it is trusted', async () => {
    open(fake({ trust: 'It runs programs.' }));
    const one = openWindow('one');
    await expect(one.connect()).rejects.toThrow('not trusted');
    trusted = true;
    await one.connect();
  });

  it('show only code that they have named', async () => {
    open(fake());
    const outside = path.join(root, 'library.fake');
    fs.writeFileSync(outside, 'a\r\nb');
    const one = openWindow('one');
    await one.connect();
    const ref = { projectId: PROJECT, type: 'fake' };
    const uri = pathToFileURL(outside).href;
    await expect(service.source(ref, uri)).rejects.toThrow();
    await one.request('textDocument/definition', { target: uri });
    expect(await service.source(ref, uri)).toEqual({ name: 'library.fake', text: 'a\nb' });
  });

  it('end with the app, and leave room for a few windows only', async () => {
    open(fake());
    const one = openWindow('one');
    await one.connect();
    const { pid } = (await one.request('initialize', {})).result as { pid: number };
    openWindow('two');
    openWindow('three');
    expect(() => openWindow('four')).toThrow('3 windows');
    await service.onModuleDestroy();
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it('complete JavaScript and TypeScript', async () => {
    open(typescriptRecipe());
    fs.writeFileSync(path.join(root, 'tsconfig.json'), '{ "compilerOptions": { "strict": true, "module": "esnext", "moduleResolution": "bundler" } }');
    fs.writeFileSync(path.join(root, 'user.ts'), 'export interface User { name: string; age: number }\n/** Says hello. */\nexport const greetUser = (user: User) => user.name;\n');
    const one = openWindow('one', 'typescript');
    const { rootUri } = await one.connect();
    const uri = `${rootUri}/main.ts`;
    const text = "import type { User } from './user';\nconst user: User = { name: 'a', age: 'b' };\nuser.;\ngreetU\n";
    one.notify('textDocument/didOpen', { textDocument: { uri, text, version: 0, languageId: 'typescript' } });
    type Items = { items: Array<{ label: string; data?: unknown }> };
    const complete = async (line: number, character: number) => ((await one.request('textDocument/completion', { textDocument: { uri }, position: at(line, character) })).result as Items | null)?.items ?? [];
    expect((await complete(2, 5)).map(({ label }) => label)).toEqual(expect.arrayContaining(['name', 'age']));
    const item = (await complete(3, 6)).find(({ label }) => label === 'greetUser');
    const { result } = await one.request('completionItem/resolve', item);
    expect(JSON.stringify((result as { additionalTextEdits: unknown }).additionalTextEdits)).toContain('greetUser');
    expect((await until(() => one.diagnostics().find(({ diagnostics }) => diagnostics.some(({ message }) => message.includes("'string' is not assignable to type 'number'"))))).uri).toBe(uri);
  }, 30_000);
});

describe('sources of a Java project without a build', () => {
  it('begin where the package of a file begins', () => {
    expect(sourceFolder('src/com/example/App.java', '// package no;\npackage com.example;\nclass App {}')).toBe('src');
    expect(sourceFolder('com/example/App.java', '/* a */ package com.example;')).toBe('');
    expect(sourceFolder('src/App.java', 'class App {}')).toBe('src');
    expect(sourceFolder('App.java', 'class App {}')).toBe('');
    expect(sourceFolder('other/App.java', 'package com.example;')).toBeNull();
    expect(sourceFolder('xcom/example/App.java', 'package com.example;')).toBeNull();
  });
});
