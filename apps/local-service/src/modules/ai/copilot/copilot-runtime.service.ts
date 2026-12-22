import { BadRequestException, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { CopilotStatus } from '@tiger-developer-platform/contracts';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fetch as undiciFetch } from 'undici';

import { StorageService } from '../../../core/storage/storage.service';
import { HttpProxyService } from '../../http/proxy/http-proxy.service';

/** Must be the version of @microsoft/copilot-sdk: the two speak one protocol (checked by a test). */
export const RUNTIME_VERSION = '2.0.16';
const NPM_REGISTRY = 'https://registry.npmjs.org';

/**
 * SHA-512 of each platform's package, as published on npm ("dist.integrity").
 * Pinned here, so the file can come from any mirror.
 */
export const RUNTIME_PACKAGES: Record<string, string> = {
  'win32-x64': 'ulFSaRYoaG9iyr80msxvPCkKej4k70KT1eIhuwKYMxiX9RDHI4RaK/M4Wb+JGJVAXOiSZItGe01/+1qYnMevsw==',
  'win32-arm64': 'eS8Zv77URHDB0FncokuCX55U6VKfYxI+QtSS6GDN4Gn53vk43wwGMKlsbaFRRNv3jr7porKR6wM5K8kaHoEiXg==',
  'darwin-x64': 'yStb+HwFXHv8p9zAQVKC0wd4syI/7MeKbwxqYUeDffP1wTIN95Q7STb7nJoD3YMsqwPKH+tvEpSIr1H2PrDssQ==',
  'darwin-arm64': 'u4HI+WyZCZh80S/hYpiTzsBZ0yzkjFEz2vhLcCJIYHVZDcJ8QkMmEFlCFnBT5byGc0VctrPBr9wzc3pGBpv4nQ==',
  'linux-x64': 'GOMrPzcwbcKgehRsRuCJXEU1YnMLvYC2RWq9ZYOFnXg2kur0cAkv2uH8a6jRvnOy9Ot3qXiima+gkloNUDARXw==',
  'linux-arm64': 'PziGp6fVYlRs9Ab76Ct8zP41QsIdu6IQK+0CVMKEahCSVMG5zwnGgDIFv5RkvzTiWfkk2w3UjGQ6OZBZ9lufgw==',
};

/**
 * The GitHub Copilot runtime: about 100 MB, so it is not part of the app but
 * downloaded from npm when the user asks for it, into the data folder.
 */
@Injectable()
export class CopilotRuntimeService implements OnModuleDestroy {
  private readonly logger = new Logger(CopilotRuntimeService.name);
  private readonly platform = `${process.platform}-${process.arch}`;
  private download: { cancel: AbortController; done: Promise<void>; unpacking: boolean; received: number; total: number } | null = null;
  private error: string | null = null;

  constructor(
    private readonly storage: StorageService,
    private readonly proxy: HttpProxyService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.cancel();
  }

  /** Holds the runtime, and in `data` what it writes itself. */
  get folder(): string {
    return path.join(this.storage.getDataDirectory(), 'copilot');
  }

  private get installFolder(): string {
    return path.join(this.folder, `runtime-${RUNTIME_VERSION}-${this.platform}`);
  }

  /** The program to start, or null when it is not downloaded. */
  executable(): string | null {
    const file = path.join(
      this.installFolder,
      'prebuilds',
      this.platform,
      process.platform === 'win32' ? 'copilot-runtime.exe' : 'copilot-runtime',
    );
    return fs.existsSync(file) ? file : null;
  }

  /** Whether only the runtime of another version of the app is there. */
  outdated(): boolean {
    if (this.executable()) return false;
    try {
      return fs.readdirSync(this.folder).some((entry) => entry.startsWith('runtime-'));
    } catch {
      return false;
    }
  }

  status(): CopilotStatus['runtime'] {
    const { download } = this;
    const state = download
      ? download.unpacking
        ? 'unpacking'
        : 'downloading'
      : this.executable()
        ? 'ready'
        : RUNTIME_PACKAGES[this.platform]
          ? 'missing'
          : 'unsupported';
    return { state, outdated: state === 'missing' && this.outdated(), received: download?.received ?? 0, total: download?.total ?? 0, error: this.error };
  }

  /** Starts the download; `status` tells how it goes. */
  start(registry = NPM_REGISTRY): void {
    if (this.download || this.executable()) return;
    const hash = RUNTIME_PACKAGES[this.platform];
    if (!hash) throw new BadRequestException(`GitHub Copilot is not available for ${this.platform}.`);
    const name = `copilot-sdk-${this.platform}`;
    const url = `${registryUrl(registry)}/@microsoft/${name}/-/${name}-${RUNTIME_VERSION}.tgz`;
    this.error = null;
    const cancel = new AbortController();
    const download = { cancel, done: Promise.resolve(), unpacking: false, received: 0, total: 0 };
    this.download = download;
    download.done = this.install(url, hash, download)
      .catch((error: unknown) => {
        if (cancel.signal.aborted) return;
        this.error = `The download failed: ${reason(error)}`;
        this.logger.warn(`Copilot runtime from ${url}: ${reason(error)}`);
      })
      .finally(() => {
        this.download = null;
      });
  }

  async cancel(): Promise<void> {
    this.download?.cancel.abort();
    await this.download?.done;
  }

  /** Deletes the runtime and what it wrote. The runtime must not be running. */
  async remove(): Promise<void> {
    await this.cancel();
    this.error = null;
    await fs.promises.rm(this.folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  private async install(url: string, hash: string, progress: NonNullable<CopilotRuntimeService['download']>): Promise<void> {
    const { signal } = progress.cancel;
    await fs.promises.mkdir(this.folder, { recursive: true });
    // Also clears what an interrupted download or an earlier version left.
    for (const entry of await fs.promises.readdir(this.folder)) {
      if (/^(runtime|download)-/.test(entry)) await fs.promises.rm(path.join(this.folder, entry), { recursive: true, force: true });
    }
    const work = await fs.promises.mkdtemp(path.join(this.folder, 'download-'));
    try {
      const dispatcher = this.proxy.dispatcher(false);
      const response = await undiciFetch(url, { signal, ...(dispatcher ? { dispatcher } : {}) });
      if (!response.ok || !response.body) throw new Error(`the server answered ${response.status}`);
      progress.total = Number(response.headers.get('content-length')) || 0;
      const digest = createHash('sha512');
      const archive = path.join(work, 'runtime.tgz');
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, next) {
          progress.received += chunk.length;
          digest.update(chunk);
          next(null, chunk);
        },
      });
      await pipeline(response.body, measure, fs.createWriteStream(archive), { signal });
      // Nothing is unpacked or run unless it is exactly the published file.
      if (digest.digest('base64') !== hash) throw new Error('the file is not the published one (checksum mismatch)');

      progress.unpacking = true;
      const unpacked = path.join(work, 'runtime');
      await fs.promises.mkdir(unpacked);
      await untar(archive, unpacked, signal);
      await rename(unpacked, this.installFolder);
    } finally {
      await fs.promises.rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    }
  }
}

function registryUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new BadRequestException('Enter the address of the npm registry, such as https://nexus.example.com/repository/npm.');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new BadRequestException('The registry must be an http or https address without a user name or parameters.');
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error && error.cause.message ? error.cause.message : error.message;
}

/** Unpacks an npm package with the system's tar (Windows 10 and later have one). */
function untar(archive: string, target: string, signal: AbortSignal): Promise<void> {
  const system = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
  const program = process.platform === 'win32' ? system : 'tar';
  return new Promise((resolve, reject) => {
    const child = spawn(program, ['-xzf', archive, '-C', target, '--strip-components=1'], { windowsHide: true, signal, stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (chunk: Buffer) => (errors = (errors + chunk.toString()).slice(-500)));
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`it could not be unpacked (${errors.trim() || `code ${code}`})`))));
  });
}

/** Virus scanners hold new files open for a moment on Windows. */
async function rename(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (error) {
      if (attempt >= 20) throw error;
      await delay(500);
    }
  }
}
