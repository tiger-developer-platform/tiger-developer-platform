import { Logger } from '@nestjs/common';
import type { ServerProgress } from '@tiger-developer-platform/contracts';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fetch, type Dispatcher } from 'undici';

import { runTool } from './process';
import { newestFirst } from './versions';

/** A file to download, with the checksum its publisher gives. */
export interface SoftwareArtifact {
  url: string;
  /** Tried when the file is not at `url` (any more). */
  fallbackUrl?: string;
  file: string;
  checksum: { algorithm: 'sha256' | 'sha512'; value: string };
}

/** Reads a small text from the internet, through the app's proxy. */
export type ReadText = (url: string, signal?: AbortSignal) => Promise<string>;

/** A program that can be downloaded. */
export interface Software {
  /** `archives` and `installations` tell what to choose, when what the user has chosen is something else. */
  readonly product: { id: string; name: string; archives: string; installations: string };
  artifact(version: string, read: ReadText): Promise<SoftwareArtifact>;
  /** The version of the program in a folder; null when it is something else. */
  inspect(home: string): Promise<string | null>;
}

type OnProgress = (progress: ServerProgress) => void;

interface Install {
  promise: Promise<string>;
  progress: ServerProgress;
  listeners: Set<OnProgress>;
  abort: AbortController;
}

const USER_AGENT = 'Mozilla/5.0 (compatible; developer-tool)';
/** Of a list of versions or a checksum. */
const MAX_TEXT = 8 * 1024 * 1024;
const TEXT_TIMEOUT_MS = 30_000;
/** A download that brings nothing for this long has failed. */
const STALL_MS = 60_000;
/** Tries without any progress before a download is given up. */
const RETRIES = 4;
const RETRY_MS = 1000;
const VERSION = /^\d+(\.\d+){1,3}$/;

/** Program files in a folder of the app: downloads, checks and unpacks them, each version once. */
export class SoftwareStore {
  private readonly logger = new Logger(SoftwareStore.name);
  private readonly installs = new Map<string, Install>();

  /** `dispatcher`: the way to the internet, with the user's proxy and certificates. */
  constructor(
    private readonly rootFolder: () => string,
    private readonly dispatcher: () => Dispatcher | undefined,
  ) {}

  get root(): string {
    return this.rootFolder();
  }

  private get directory(): string {
    return path.join(this.root, 'software');
  }

  /** At the start of the app. */
  cleanUp(): void {
    // What was left when the app was closed in the middle of it.
    fs.rmSync(this.workDirectory, { recursive: true, force: true });
  }

  private get workDirectory(): string {
    return path.join(this.root, 'work');
  }

  home(recipe: Software, version: string): string {
    return path.join(this.directory, `${recipe.product.id}-${version}`);
  }

  isInstalled(recipe: Software, version: string): boolean {
    return VERSION.test(version) && fs.existsSync(this.home(recipe, version));
  }

  installed(recipe: Software): string[] {
    const prefix = `${recipe.product.id}-`;
    const names = fs.existsSync(this.directory) ? fs.readdirSync(this.directory) : [];
    return newestFirst(names.filter((name) => name.startsWith(prefix) && VERSION.test(name.slice(prefix.length))).map((name) => name.slice(prefix.length)));
  }

  async remove(recipe: Software, version: string): Promise<void> {
    if (this.isInstalled(recipe, version)) await removeFolder(this.home(recipe, version));
  }

  /** A small text from the internet. */
  readonly readText = async (url: string, signal?: AbortSignal): Promise<string> => {
    const response = await this.request(url, AbortSignal.any([AbortSignal.timeout(TEXT_TIMEOUT_MS), ...(signal ? [signal] : [])]));
    if (!response.ok) throw new HttpStatusError(url, response.status);
    const text = await response.text();
    if (text.length > MAX_TEXT) throw new Error(`The answer of ${new URL(url).host} is too long.`);
    return text;
  };

  /** Installs a version if it is not there yet. Servers that need the same one wait for the same download. */
  async install(recipe: Software, version: string, onProgress: OnProgress, signal: AbortSignal): Promise<void> {
    if (this.isInstalled(recipe, version)) return;
    if (!VERSION.test(version)) throw new Error(`"${version}" is not a version.`);
    await this.shared(`${recipe.product.id}-${version}`, onProgress, signal, async (report, abort) => {
      const artifact = await recipe.artifact(version, this.readText);
      return this.inWorkFolder(async (work) => {
        const file = path.join(work, 'archive');
        await this.download(artifact, file, report, abort);
        return this.unpack(recipe, file, work, report, abort, version);
      });
    });
  }

  /** Installs what is in an archive of the user, and gives its version. */
  async installArchive(recipe: Software, archive: string, onProgress: OnProgress, signal: AbortSignal): Promise<string> {
    return this.shared(`${recipe.product.id}:${archive}`, onProgress, signal, (report, abort) => this.inWorkFolder((work) => this.unpack(recipe, archive, work, report, abort, null)));
  }

  /**
   * The program in a folder of the user: the one it was unpacked or installed in, or its
   * `bin`. Nothing is copied or changed there.
   */
  async findInstallation(recipe: Software, folder: string): Promise<{ home: string; version: string }> {
    if (!path.isAbsolute(folder)) throw new Error('Enter the full path of the folder.');
    const start = path.normalize(folder);
    if (!fs.statSync(start, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder ${start}.`);
    // Homebrew keeps the files of Kafka in "libexec"; Kafka has "bin/windows".
    for (const home of new Set([start, path.join(start, 'libexec'), onlyFolder(start), path.dirname(start), path.dirname(path.dirname(start))])) {
      const version = await recipe.inspect(home);
      if (version && VERSION.test(version)) return { home, version };
    }
    throw new Error(`${recipe.product.name} was not found in ${start}. ${recipe.product.installations}`);
  }

  private async shared(key: string, onProgress: OnProgress, signal: AbortSignal, work: (report: OnProgress, signal: AbortSignal) => Promise<string>): Promise<string> {
    signal.throwIfAborted();
    let install = this.installs.get(key);
    if (!install) {
      const abort = new AbortController();
      const created: Install = { progress: { step: 'download', done: 0, total: null }, listeners: new Set(), abort, promise: Promise.resolve('') };
      const report: OnProgress = (progress) => {
        created.progress = progress;
        for (const listener of created.listeners) listener(progress);
      };
      created.promise = work(report, abort.signal).finally(() => this.installs.delete(key));
      // Everyone who waited may have given up; those who did not get the error below.
      created.promise.catch(() => undefined);
      this.installs.set(key, created);
      install = created;
    }
    const { listeners, abort, promise, progress } = install;
    listeners.add(onProgress);
    onProgress(progress);
    let stop: () => void = () => undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          stop = () => reject(signal.reason as Error);
          signal.addEventListener('abort', stop, { once: true });
        }),
      ]);
    } finally {
      signal.removeEventListener('abort', stop);
      listeners.delete(onProgress);
      // Nobody waits for it any more.
      if (!listeners.size) {
        abort.abort(new Error('Cancelled.'));
        if (this.installs.get(key) === install) this.installs.delete(key);
      }
    }
  }

  private async inWorkFolder<T>(work: (directory: string) => Promise<T>): Promise<T> {
    const directory = path.join(this.workDirectory, randomUUID());
    fs.mkdirSync(directory, { recursive: true });
    try {
      return await work(directory);
    } finally {
      await removeFolder(directory).catch((error: unknown) => this.logger.warn(`${directory} could not be deleted: ${String(error)}`));
    }
  }

  private async request(url: string, signal: AbortSignal, from = 0) {
    try {
      const response = await fetch(url, { dispatcher: this.dispatcher(), signal, headers: { 'user-agent': USER_AGENT, ...(from ? { range: `bytes=${from}-` } : {}) } });
      // A redirect must not lead to a connection that others can change.
      if (new URL(url).protocol === 'https:' && new URL(response.url).protocol !== 'https:') throw new Error('it redirects to an address without https');
      return response;
    } catch (error) {
      if (signal.aborted && (signal.reason as Error)?.name !== 'TimeoutError') throw signal.reason;
      throw new Error(`${new URL(url).host} could not be reached: ${reasonOf(error)}. If this computer needs a proxy, set it in the settings of the HTTP client. ${ELSEWHERE}`, { cause: error });
    }
  }

  /** Downloads and checks a file. When the connection breaks it goes on from there, unless nothing more comes. */
  private async download({ url, fallbackUrl, checksum }: SoftwareArtifact, file: string, report: OnProgress, signal: AbortSignal): Promise<void> {
    let from = url;
    let total: number | null = null;
    let done = 0;
    let failures = 0;
    let hash = createHash(checksum.algorithm);
    const handle = await fs.promises.open(file, 'w');
    try {
      for (;;) {
        const before = done;
        const stalled = new AbortController();
        const timer = setTimeout(() => stalled.abort(new Error(`nothing came for ${STALL_MS / 1000} seconds`)), STALL_MS);
        try {
          let response = await this.request(from, AbortSignal.any([signal, stalled.signal]), done);
          if (response.status === 404 && fallbackUrl && from !== fallbackUrl) {
            await response.body?.cancel();
            from = fallbackUrl;
            response = await this.request(from, AbortSignal.any([signal, stalled.signal]), done);
          }
          if (!response.ok || !response.body) throw new HttpStatusError(from, response.status);
          if (done && response.status !== 206) {
            // This server cannot go on in the middle.
            done = 0;
            hash = createHash(checksum.algorithm);
            await handle.truncate(0);
          }
          total = done + Number(response.headers.get('content-length')) || null;
          report({ step: 'download', done, total });
          for await (const chunk of response.body) {
            timer.refresh();
            const bytes = chunk as Uint8Array;
            await handle.write(bytes, 0, bytes.length, done);
            hash.update(bytes);
            done += bytes.length;
            report({ step: 'download', done, total });
          }
          if (total !== null && done < total) throw new Error('the connection was closed');
          break;
        } catch (error) {
          signal.throwIfAborted();
          if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw new Error('There is not enough free space on the disk.', { cause: error });
          if (error instanceof HttpStatusError || !done) throw error;
          failures = done > before ? 1 : failures + 1;
          if (failures > RETRIES) throw new Error(`The download from ${new URL(from).host} broke off: ${reasonOf(error)}.`, { cause: error });
          await delay(RETRY_MS * failures, undefined, { signal });
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      await handle.close();
    }
    if (hash.digest('hex') !== checksum.value.toLowerCase()) throw new Error(`The file from ${new URL(from).host} is not the one its publisher describes (its ${checksum.algorithm.toUpperCase()} checksum differs). It was deleted. Try again, and if it happens again, something on the way changes the download.`);
  }

  /** Unpacks next to the other versions, and moves it there only when it is whole. */
  private async unpack(recipe: Software, archive: string, work: string, report: OnProgress, signal: AbortSignal, expected: string | null): Promise<string> {
    report({ step: 'unpack', done: 0, total: null });
    const target = path.join(work, 'files');
    fs.mkdirSync(target);
    const { code, output } = await runTool(await unpackCommand(archive, target), signal).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new Error('The program that unpacks archives (tar or unzip) is not on this computer.', { cause: error });
      throw error;
    });
    if (code !== 0) throw new Error(`The archive could not be unpacked: ${output.trim().split('\n').slice(-3).join(' ').slice(0, 400) || `code ${code}`}`);
    const home = innerFolder(target);
    const version = await recipe.inspect(home);
    if (!version || !VERSION.test(version)) throw new Error(`This is not an archive of ${recipe.product.name} for this computer. ${recipe.product.archives}`);
    if (expected !== null && version !== expected) throw new Error(`The archive has version ${version} in place of ${expected}.`);
    signal.throwIfAborted();
    if (!this.isInstalled(recipe, version)) {
      fs.mkdirSync(this.directory, { recursive: true });
      await retryBusy(() => fs.promises.rename(home, this.home(recipe, version)));
    }
    return version;
  }
}

/** What happened, as far as it is told; undici puts that into the cause. */
function reasonOf(error: unknown): string {
  const { cause, message, name } = error as Error;
  if (name === 'TimeoutError') return 'it did not answer in time';
  return cause instanceof Error ? cause.message || ((cause as NodeJS.ErrnoException).code ?? message) : message;
}

const ELSEWHERE = 'You can also use one that is on this computer already, by its folder, or an archive file.';

class HttpStatusError extends Error {
  constructor(
    url: string,
    readonly status: number,
  ) {
    super(
      status === 404
        ? `The file is not at ${new URL(url).host} (any more).`
        : status === 403 || status === 429
          ? `${new URL(url).host} refused the request (${status}). The network of a company may block it, or it allows only some requests an hour. ${ELSEWHERE}`
          : status === 407
            ? 'The proxy needs a sign-in, or its user name or password is wrong (407).'
            : `${new URL(url).host} answered with an error (${status}).`,
    );
  }
}

/** The system's own tar reads .tar.gz everywhere, and .zip where it is bsdtar (macOS, Windows). */
async function unpackCommand(archive: string, target: string) {
  const handle = await fs.promises.open(archive, 'r');
  const start = Buffer.alloc(2);
  await handle.read(start, 0, 2, 0).finally(() => handle.close());
  if (start.toString('latin1') === 'PK' && process.platform === 'linux') return { file: 'unzip', args: ['-q', archive, '-d', target] };
  // Windows: another tar on PATH (Git's) takes "C:" for the name of a computer.
  const own = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  return { file: process.platform === 'win32' && fs.existsSync(own) ? own : 'tar', args: ['-xf', archive, '-C', target] };
}

/** The only folder in a folder, whatever files are next to it, such as the archive it came from. */
function onlyFolder(folder: string): string {
  const inside = fs.readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
  return inside.length === 1 ? path.join(folder, inside[0].name) : folder;
}

/** Archives have one folder with everything in it. */
function innerFolder(directory: string): string {
  let current = directory;
  for (let depth = 0; depth < 3; depth++) {
    const entries = fs.readdirSync(current, { withFileTypes: true }).filter((entry) => !entry.name.startsWith('.') && entry.name !== '__MACOSX');
    if (entries.length !== 1 || !entries[0].isDirectory()) break;
    current = path.join(current, entries[0].name);
  }
  return current;
}

/** On Windows a virus scanner can hold new files for a moment. */
async function retryBusy(action: () => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= 10 || !['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(300);
    }
  }
}

export const removeFolder = (directory: string) => fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
