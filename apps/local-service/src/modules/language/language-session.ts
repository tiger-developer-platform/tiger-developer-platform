import type { LanguageServerState, LanguageSource } from '@tiger-developer-platform/contracts';
import type { ChildProcess } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { spawnGuarded } from '../../core/software/process';
import { watchFiles } from './file-watch';
import { encodeMessage, MessageReader, type RpcMessage } from './json-rpc';
import type { LanguageRecipe } from './language-recipe';
import { applyChanges, type TextChange } from './text-changes';

const STOP_MS = 3000;
/** One that ends again and again is not started anymore. */
const MAX_CRASHES = 3;
const CRASHES_MS = 5 * 60_000;
const CANCELLED = -32800;
const FAILED = -32803;

/** What the editor can do; the same for all windows. */
const CAPABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  textDocument: {
    synchronization: { didSave: true },
    completion: {
      contextSupport: true,
      completionItem: { snippetSupport: true, documentationFormat: ['markdown', 'plaintext'], labelDetailsSupport: true, insertReplaceSupport: false, resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] } },
      completionList: { itemDefaults: ['commitCharacters', 'editRange', 'insertTextFormat', 'data'] },
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: { contextSupport: true, signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
    definition: {},
    publishDiagnostics: { versionSupport: true, tagSupport: { valueSet: [1, 2] } },
  },
  workspace: { configuration: true, didChangeConfiguration: {}, didChangeWatchedFiles: { dynamicRegistration: true }, workspaceFolders: true },
  window: { workDoneProgress: true },
};

interface ClientText {
  text: string;
  version: number;
  languageId: string;
}

/** A file that is open in one or more windows. The server knows the text of one of them, the owner. */
interface SharedDocument {
  owner: string;
  version: number;
  texts: Map<string, ClientText>;
}

interface Pending {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: { code: number; message: string }) => void;
  /** The request of a window, which may take it back. */
  client?: string;
  clientId?: RpcMessage['id'];
}

interface DocumentParams {
  textDocument?: { uri?: string; version?: number; languageId?: string; text?: string };
  contentChanges?: TextChange[];
}

interface SessionOptions {
  project: { id: string; root: string };
  recipe: LanguageRecipe;
  send: (client: string, message: RpcMessage) => void;
  onState: (state: LanguageServerState) => void;
}

/**
 * The server of one language for one project. The protocol knows a single client, so this is
 * the client, and the editors of all windows share it: each has its own text and request numbers.
 */
export class LanguageSession {
  readonly rootUri: string;
  state: LanguageServerState;
  private child: ChildProcess | null = null;
  private ready: Promise<unknown> | null = null;
  private lastId = 0;
  private readonly pending = new Map<number, Pending>();
  private readonly documents = new Map<string, SharedDocument>();
  private readonly progress = new Map<string, { title: string; text: string }>();
  /** Places the server itself has named: only these are read for the user. */
  private readonly sources = new Set<string>();
  private settings: Record<string, unknown> = {};
  private crashes: number[] = [];
  private unwatch: (() => void) | null = null;
  private stopped = false;

  constructor(private readonly options: SessionOptions) {
    const { project, recipe } = options;
    this.rootUri = pathToFileURL(project.root).href.replace(/\/$/, '');
    this.state = { projectId: project.id, type: recipe.type.id, state: 'starting', activity: null, error: null };
  }

  get hasDocuments(): boolean {
    return this.documents.size > 0;
  }

  /** Starts it, unless it runs. */
  start(): void {
    if (this.ready || this.stopped) return;
    this.update({ state: 'starting', activity: null, error: null });
    const ready = this.launch();
    this.ready = ready;
    ready.then(
      () => this.ready === ready && this.update({ state: 'ready' }),
      (error: unknown) => {
        if (this.ready !== ready || this.stopped) return;
        this.end();
        this.update({ state: 'failed', activity: null, error: error instanceof Error ? error.message : String((error as { message?: string }).message ?? error) });
      },
    );
  }

  async restart(): Promise<void> {
    this.crashes = [];
    await this.shutDown();
    this.start();
  }

  /** For good. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.shutDown();
  }

  /** A message of an editor. */
  receive(client: string, message: RpcMessage): void {
    const { id, method } = message;
    if (!method) return;
    if (method === 'initialize') {
      void this.answer(client, id, (this.ready ?? Promise.reject(new Error(this.state.error ?? 'It does not run.'))) as Promise<unknown>);
      return;
    }
    const params = (message.params ?? {}) as DocumentParams & { id?: unknown };
    const uri = params.textDocument?.uri;
    if (id !== undefined) {
      if (uri) this.own(client, uri);
      void this.answer(client, id, this.request(method, message.params, { client, clientId: id }).then((result) => this.noteSources(method, result)));
      return;
    }
    switch (method) {
      case 'textDocument/didOpen':
        return this.open(client, params);
      case 'textDocument/didChange':
        return this.change(client, params);
      case 'textDocument/didClose':
        return this.close(client, uri!);
      case 'textDocument/didSave':
        return this.documents.has(uri!) ? this.notify(method, { textDocument: { uri } }) : undefined;
      case '$/cancelRequest': {
        const request = [...this.pending].find(([, item]) => item.client === client && item.clientId === params.id);
        if (request) this.notify(method, { id: request[0] });
      }
    }
  }

  /** Clients whose name begins so are gone. */
  leave(prefix: string): void {
    for (const [uri, { texts }] of this.documents) for (const client of texts.keys()) if (client.startsWith(prefix)) this.close(client, uri);
  }

  /** Code that the server has named as a place. */
  async source(uri: string, readFile: (uri: string) => Promise<LanguageSource>): Promise<LanguageSource | null> {
    if (!this.sources.has(uri)) return null;
    if (uri.startsWith('file:')) return readFile(uri);
    return (await this.options.recipe.source?.(uri, (method, params) => this.request(method, params))) ?? null;
  }

  // --- The server -------------------------------------------------------------

  private async launch(): Promise<unknown> {
    const { project, recipe } = this.options;
    const { command, initializationOptions, settings } = await recipe.launch(project);
    if (this.stopped) throw new Error('It was stopped.');
    this.settings = settings;
    const child = spawnGuarded(command, 'SIGTERM', 0, true);
    this.child = child;
    let errors = '';
    const reader = new MessageReader((message) => this.child === child && this.fromServer(message));
    child.stdout!.on('data', (chunk: Buffer) => {
      try {
        reader.add(chunk);
      } catch {
        // Not the protocol anymore.
        child.kill();
      }
    });
    child.stderr!.on('data', (chunk: Buffer) => (errors = (errors + chunk.toString('utf8')).slice(-4000)));
    child.stdin!.on('error', () => undefined);
    const ended = new Promise<never>((_, reject) => {
      child.once('error', (error) => reject(new Error(`${recipe.type.name} could not be started: ${error.message}`)));
      child.once('exit', (code) => {
        // What it has written last may come a little later.
        setTimeout(() => {
          reject(new Error(`${recipe.type.name} ended with code ${code}.${errors.trim() ? `\n\n${errors.trim()}` : ''}`));
          if (this.child === child && this.state.state === 'ready') this.crashed();
        }, 50);
      });
    });
    // It also ends later, when nobody waits for this anymore.
    ended.catch(() => undefined);
    const folder = { uri: this.rootUri, name: project.root };
    const result = await Promise.race([ended, this.request('initialize', { processId: process.pid, clientInfo: { name: 'Tiger Developer Platform' }, locale: 'en', rootUri: this.rootUri, rootPath: project.root, workspaceFolders: [folder], capabilities: CAPABILITIES, initializationOptions }, {}, true)]);
    this.write({ method: 'initialized', params: {} });
    this.write({ method: 'workspace/didChangeConfiguration', params: { settings } });
    // After a crash the windows do not know of, or when they were quicker.
    for (const [uri, document] of this.documents) this.sendOpen(uri, document);
    if (recipe.watch) this.unwatch = watchFiles(project.root, recipe.watch, (changes) => this.notify('workspace/didChangeWatchedFiles', { changes: changes.map(({ file, type }) => ({ uri: pathToFileURL(file).href, type })) }));
    return result;
  }

  private crashed(): void {
    this.end();
    const now = Date.now();
    this.crashes = [...this.crashes.filter((time) => now - time < CRASHES_MS), now];
    if (this.crashes.length < MAX_CRASHES) this.start();
    else this.update({ state: 'failed', activity: null, error: `${this.options.recipe.type.name} has ended several times.` });
  }

  /** Forgets the program. */
  private end(): ChildProcess | null {
    const { child } = this;
    this.child = null;
    this.ready = null;
    this.unwatch?.();
    this.unwatch = null;
    this.progress.clear();
    for (const { reject } of this.pending.values()) reject({ code: CANCELLED, message: 'The language server has ended.' });
    this.pending.clear();
    return child;
  }

  private async shutDown(): Promise<void> {
    const ready = this.state.state === 'ready';
    const child = this.end();
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    if (ready && child.stdin?.writable) {
      // It may have something to save; "exit" only counts after the answer, for which a moment is given.
      child.stdin.write(encodeMessage({ id: ++this.lastId, method: 'shutdown' }));
      setTimeout(() => child.stdin?.writable && child.stdin.write(encodeMessage({ method: 'exit' })), 300).unref();
    } else child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
    await gone;
    clearTimeout(timer);
  }

  private write(message: RpcMessage): void {
    if (this.child?.stdin?.writable) this.child.stdin.write(encodeMessage(message));
  }

  /** Not before the server is ready; what is open is sent then anyway. */
  private notify(method: string, params: unknown): void {
    if (this.state.state === 'ready') this.write({ method, params });
  }

  private async request(method: string, params: unknown, from: Pick<Pending, 'client' | 'clientId'> = {}, first = false): Promise<unknown> {
    // Without waiting when it runs: what is sent has to stay in its order.
    if (!first && this.state.state !== 'ready') await this.ready;
    if (!this.child) throw { code: FAILED, message: 'The language server does not run.' };
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { ...from, method, resolve, reject });
      this.write({ id, method, params });
    });
  }

  private async answer(client: string, id: RpcMessage['id'], result: Promise<unknown>): Promise<void> {
    try {
      this.options.send(client, { jsonrpc: '2.0', id, result: (await result) ?? null });
    } catch (error) {
      const { code = FAILED, message = String(error) } = error as { code?: unknown; message?: string };
      this.options.send(client, { jsonrpc: '2.0', id, error: { code: typeof code === 'number' ? code : FAILED, message } });
    }
  }

  private fromServer(message: RpcMessage): void {
    const { id, method } = message;
    if (method && id !== undefined) {
      this.write({ id, ...this.reply(method, message.params) });
    } else if (method) {
      this.notified(method, message.params);
    } else {
      const request = this.pending.get(id as number);
      this.pending.delete(id as number);
      if (message.error) request?.reject(message.error);
      else request?.resolve(message.result);
    }
  }

  /** What the server asks the editor. */
  private reply(method: string, params: unknown): Pick<RpcMessage, 'result' | 'error'> {
    switch (method) {
      case 'workspace/configuration':
        return { result: (params as { items: Array<{ section?: string }> }).items.map(({ section }) => section?.split('.').reduce<unknown>((value, name) => (value as Record<string, unknown> | undefined)?.[name], this.settings) ?? null) };
      case 'workspace/applyEdit':
        return { result: { applied: false } };
      case 'workspace/workspaceFolders':
        return { result: [{ uri: this.rootUri, name: this.options.project.root }] };
      case 'window/workDoneProgress/create':
      case 'window/showMessageRequest':
      case 'client/registerCapability':
      case 'client/unregisterCapability':
        return { result: null };
      default:
        return { error: { code: -32601, message: 'Not supported.' } };
    }
  }

  private notified(method: string, params: unknown): void {
    if (method === 'textDocument/publishDiagnostics') {
      const { uri, version, diagnostics } = params as { uri: string; version?: number | null; diagnostics: unknown };
      const document = this.documentOf(uri);
      const text = document && document[1].texts.get(document[1].owner)?.text;
      // For an older text: the next ones are on their way.
      if (!document || (typeof version === 'number' && version !== document[1].version)) return;
      // Windows with another text get theirs when it is their turn.
      for (const [client, own] of document[1].texts) if (own.text === text) this.options.send(client, { jsonrpc: '2.0', method, params: { uri: document[0], version: own.version, diagnostics } });
      return;
    }
    if (method === '$/progress') {
      const { token, value } = params as { token: string | number; value: { kind: string; title?: string; message?: string; percentage?: number } };
      const title = value.title ?? this.progress.get(String(token))?.title ?? '';
      if (value.kind === 'end') this.progress.delete(String(token));
      else this.progress.set(String(token), { title, text: (value.message?.startsWith(title) ? value.message : [title, value.message].filter(Boolean).join(': ')).slice(0, 200) });
      this.update({ activity: [...this.progress.values()].filter(({ text }) => text).at(-1)?.text ?? null });
      return;
    }
    const activity = this.options.recipe.activity?.(method, params);
    if (activity !== undefined) this.update({ activity });
  }

  private update(patch: Partial<LanguageServerState>): void {
    const next = { ...this.state, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    this.state = next;
    this.options.onState(next);
  }

  private noteSources(method: string, result: unknown): unknown {
    if (method !== 'textDocument/definition' || !result) return result;
    for (const place of [result].flat() as Array<{ uri?: string; targetUri?: string }>) {
      const uri = place.uri ?? place.targetUri;
      if (uri) this.sources.add(uri);
    }
    return result;
  }

  // --- The texts of the windows -------------------------------------------------

  /** Servers write addresses in their own way: "c%3A" or "C:", with or without escapes. */
  private documentOf(uri: string): [string, SharedDocument] | undefined {
    const exact = this.documents.get(uri);
    if (exact) return [uri, exact];
    const plain = plainUri(uri);
    return [...this.documents].find(([other]) => plainUri(other) === plain);
  }

  private open(client: string, { textDocument }: DocumentParams): void {
    const { uri, text = '', version = 0, languageId = '' } = textDocument ?? {};
    if (!uri) return;
    const document = this.documents.get(uri);
    if (document) {
      document.texts.set(client, { text, version, languageId });
      this.own(client, uri, true);
      return;
    }
    const created: SharedDocument = { owner: client, version: 1, texts: new Map([[client, { text, version, languageId }]]) };
    this.documents.set(uri, created);
    if (this.state.state === 'ready') this.sendOpen(uri, created);
  }

  private change(client: string, { textDocument, contentChanges = [] }: DocumentParams): void {
    const document = textDocument?.uri ? this.documents.get(textDocument.uri) : undefined;
    const own = document?.texts.get(client);
    if (!document || !own) return;
    own.text = applyChanges(own.text, contentChanges);
    own.version = textDocument!.version ?? own.version + 1;
    if (document.owner !== client) this.own(client, textDocument!.uri!, true);
    else this.notify('textDocument/didChange', { textDocument: { uri: textDocument!.uri, version: ++document.version }, contentChanges });
  }

  private close(client: string, uri: string): void {
    const document = this.documents.get(uri);
    if (!document?.texts.delete(client)) return;
    const [next] = document.texts.keys();
    if (next === undefined) {
      this.documents.delete(uri);
      this.notify('textDocument/didClose', { textDocument: { uri } });
    } else if (document.owner === client) this.own(next, uri, true);
  }

  /** The server gets the text of this window. */
  private own(client: string, uri: string, always = false): void {
    const document = this.documents.get(uri);
    const own = document?.texts.get(client);
    if (!document || !own || (document.owner === client && !always)) return;
    document.owner = client;
    this.notify('textDocument/didChange', { textDocument: { uri, version: ++document.version }, contentChanges: [{ text: own.text }] });
  }

  private sendOpen(uri: string, { owner, version, texts }: SharedDocument): void {
    const { text, languageId } = texts.get(owner)!;
    this.write({ method: 'textDocument/didOpen', params: { textDocument: { uri, languageId, version, text } } });
  }
}

const plainUri = (uri: string): string => {
  let plain = uri;
  try {
    plain = decodeURIComponent(uri);
  } catch {
    // A "%" that is no escape.
  }
  return plain.replace(/^file:\/\/\/([a-z]):/i, (_, drive: string) => `file:///${drive.toLowerCase()}:`);
};
