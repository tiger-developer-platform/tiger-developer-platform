import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { LanguageEvent, LanguageServerRef, LanguageServerState, LanguageServerType, LanguageSource } from '@tiger-developer-platform/contracts';
import { readFile, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ProjectsService } from '../projects/projects.service';
import type { RpcMessage } from './json-rpc';
import { LANGUAGE_RECIPES, type LanguageRecipe } from './language-recipe';
import { LanguageSession } from './language-session';

/** A server without an open file ends after a while, as it needs much memory. */
const IDLE_MS = 5 * 60_000;
/** Each window holds a connection, of which a browser opens six for all windows together. */
const MAX_WINDOWS = 3;
const MAX_SOURCE = 5_000_000;

interface Watcher {
  send: (event: LanguageEvent) => void;
  end: () => void;
}

/** The language servers that run, and the windows that use them. */
@Injectable()
export class LanguageService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly windows = new Map<string, Watcher>();
  private readonly sessions = new Map<string, { session: LanguageSession; windows: Set<string>; idle: NodeJS.Timeout | null }>();

  /** Servers that are ending: another for the same project waits, as they share its folder. */
  private readonly ending = new Map<string, Promise<void>>();

  constructor(
    private readonly projects: ProjectsService,
    @Inject(LANGUAGE_RECIPES) private readonly recipes: LanguageRecipe[],
  ) {}

  onApplicationBootstrap(): void {
    const ids = new Set(this.projects.ids());
    for (const recipe of this.recipes) void recipe.cleanUp?.(ids).catch(() => undefined);
  }

  types(): LanguageServerType[] {
    return this.recipes.map(({ type }) => type);
  }

  /** Returns what ends it. */
  watch(window: string, watcher: Watcher): () => void {
    if (!this.windows.has(window) && this.windows.size >= MAX_WINDOWS) throw new ConflictException(`Completion works in ${MAX_WINDOWS} windows at once.`);
    this.windows.get(window)?.end();
    this.windows.set(window, watcher);
    watcher.send({ type: 'connected' });
    return () => {
      if (this.windows.get(window) !== watcher) return;
      this.windows.delete(window);
      for (const [key, { windows }] of this.sessions) if (windows.has(window)) this.detach(key, window);
    };
  }

  /** Starts the server unless it runs, and lets the window use it. */
  async connect(window: string, { projectId, type }: LanguageServerRef): Promise<{ rootUri: string }> {
    const recipe = this.recipes.find((item) => item.type.id === type);
    if (!recipe) throw new BadRequestException(`"${type}" is not a language server.`);
    if (recipe.type.trust && !this.projects.isTrusted(projectId)) throw new ForbiddenException('The project is not trusted.');
    // The real one, as the servers name files by it.
    const root = await realpath(await this.projects.folderOf(projectId));
    const key = keyOf({ projectId, type });
    await this.ending.get(key);
    if (!this.windows.has(window)) throw new ConflictException('The window is not connected.');
    let entry = this.sessions.get(key);
    if (!entry) {
      const windows = new Set<string>();
      const session = new LanguageSession({
        project: { id: projectId, root },
        recipe,
        send: (client, message) => {
          const [to, document] = client.split('/');
          this.windows.get(to)?.send({ type: 'message', server: { projectId, type }, document, message });
        },
        onState: (server) => this.tell(windows, server),
      });
      entry = { session, windows, idle: null };
      this.sessions.set(key, entry);
    }
    entry.windows.add(window);
    entry.session.start();
    this.tell([window], entry.session.state);
    this.lookIdle(key);
    return { rootUri: entry.session.rootUri };
  }

  receive(window: string, ref: LanguageServerRef, messages: Array<{ document: string; message: RpcMessage }>): void {
    const key = keyOf(ref);
    const entry = this.sessions.get(key);
    if (!entry?.windows.has(window)) throw new NotFoundException('The language server does not run.');
    // Each document speaks for itself, as a file can be open twice in a window.
    for (const { document, message } of messages) entry.session.receive(`${window}/${document}`, message);
    this.lookIdle(key);
  }

  /** The window does not want the server anymore: without another window it ends now. */
  async disconnect(window: string, ref: LanguageServerRef): Promise<void> {
    const key = keyOf(ref);
    if (this.sessions.get(key)?.windows.has(window)) this.detach(key, window);
    if (this.sessions.get(key)?.windows.size === 0) await this.stop(key);
  }

  async restart(ref: LanguageServerRef): Promise<void> {
    await this.sessions.get(keyOf(ref))?.session.restart();
  }

  async source(ref: LanguageServerRef, uri: string): Promise<LanguageSource> {
    const found = await this.sessions.get(keyOf(ref))?.session.source(uri, readSource);
    if (!found) throw new NotFoundException('The code of this is not there.');
    return found;
  }

  async onModuleDestroy(): Promise<void> {
    for (const { end } of this.windows.values()) end();
    this.windows.clear();
    await Promise.all([...this.sessions.keys()].map((key) => this.stop(key)));
  }

  private tell(windows: Iterable<string>, server: LanguageServerState): void {
    for (const window of windows) this.windows.get(window)?.send({ type: 'state', server });
  }

  private detach(key: string, window: string): void {
    const entry = this.sessions.get(key)!;
    entry.windows.delete(window);
    entry.session.leave(`${window}/`);
    this.lookIdle(key);
  }

  private lookIdle(key: string): void {
    const entry = this.sessions.get(key);
    if (!entry) return;
    if (entry.session.hasDocuments) {
      if (entry.idle) clearTimeout(entry.idle);
      entry.idle = null;
    } else {
      entry.idle ??= setTimeout(() => {
        // The windows connect again when they need it.
        for (const window of entry.windows) this.windows.get(window)?.send({ type: 'state', server: { ...entry.session.state, state: 'stopped', activity: null } });
        void this.stop(key);
      }, IDLE_MS).unref();
    }
  }

  private async stop(key: string): Promise<void> {
    const entry = this.sessions.get(key);
    if (!entry) return;
    this.sessions.delete(key);
    if (entry.idle) clearTimeout(entry.idle);
    const end = entry.session.stop().finally(() => this.ending.delete(key));
    this.ending.set(key, end);
    await end;
  }
}

const keyOf = ({ projectId, type }: LanguageServerRef) => `${projectId}:${type}`;

async function readSource(uri: string): Promise<LanguageSource> {
  const file = fileURLToPath(uri);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile() || info.size > MAX_SOURCE) throw new NotFoundException('The file is not there, or too large.');
  return { name: path.basename(file), text: (await readFile(file, 'utf8')).replaceAll('\r\n', '\n') };
}
