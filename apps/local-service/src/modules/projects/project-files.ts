import { BadRequestException, ConflictException, HttpException, NotFoundException } from '@nestjs/common';
import type { ProjectEntry, ProjectFile, ProjectFolder, SavedProjectFile, SaveProjectFilePayload } from '@tiger-developer-platform/contracts';
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** Largest file that is opened. */
export const FILE_LIMIT = 10 * 1024 * 1024;
const ENTRY_LIMIT = 5000;
/** Not shown, as in other editors. */
const HIDDEN = new Set(['.git', '.svn', '.hg', '.DS_Store', 'Thumbs.db']);

const windows = process.platform === 'win32';
const versionOf = (data: Buffer) => createHash('sha1').update(data).digest('hex');
const stampOf = (info: Stats) => `${info.mtimeMs}:${info.size}`;

/** Names that Windows cannot keep, or reads as something else. */
const badOnWindows = (name: string) => /[<>:"\\|?*\p{Cc}]|[. ]$/u.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);

/**
 * The files of one project. Names are relative to its folder and cannot lead out of it;
 * links in it can, as the user has put them there.
 */
export class ProjectFiles {
  constructor(private readonly root: string) {}

  /** The full path; `''` is the project itself. */
  resolve(name: string): string {
    if (!name) return this.root;
    const parts = name.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\0') || (windows && badOnWindows(part)))) throw new BadRequestException(`"${name}" is not a valid name.`);
    return path.join(this.root, ...parts);
  }

  async list(name: string): Promise<ProjectFolder> {
    try {
      const folder = this.resolve(name);
      const found = (await fs.readdir(folder, { withFileTypes: true })).filter((entry) => !HIDDEN.has(entry.name));
      const entries = await Promise.all(
        found.map(async (entry): Promise<ProjectEntry> => ({
          name: entry.name,
          folder: entry.isSymbolicLink() ? await fs.stat(path.join(folder, entry.name)).then((info) => info.isDirectory(), () => false) : entry.isDirectory(),
        })),
      );
      const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
      entries.sort((a, b) => Number(b.folder) - Number(a.folder) || order.compare(a.name, b.name));
      return { path: name, entries: entries.slice(0, ENTRY_LIMIT), more: Math.max(0, entries.length - ENTRY_LIMIT) };
    } catch {
      return { path: name, entries: null, more: 0 };
    }
  }

  async read(name: string): Promise<ProjectFile> {
    const file = this.resolve(name);
    try {
      const info = await this.regular(file, name);
      if (info.size > FILE_LIMIT) throw new BadRequestException(`The file is too large to open here (${(info.size / 1024 / 1024).toFixed(1)} MB; the limit is ${FILE_LIMIT / 1024 / 1024} MB).`);
      const data = await fs.readFile(file);
      return { data: data.toString('base64'), version: versionOf(data), stamp: stampOf(info) };
    } catch (error) {
      throw readable(error, name);
    }
  }

  /** Writes into the file that is there, so that its permissions and links stay. */
  async save({ path: name, data, version, overwrite }: SaveProjectFilePayload): Promise<SavedProjectFile> {
    const file = this.resolve(name);
    const bytes = Buffer.from(data, 'base64');
    try {
      const existing = await this.regular(file, name).then(
        () => fs.readFile(file),
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        },
      );
      if (!overwrite && (existing ? versionOf(existing) : null) !== version) {
        throw new ConflictException({ message: existing ? `"${name}" was changed by another program.` : `"${name}" was deleted by another program.`, code: 'FILE_CHANGED' });
      }
      if (!existing) await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes);
      return { version: versionOf(bytes), stamp: stampOf(await fs.stat(file)) };
    } catch (error) {
      throw readable(error, name);
    }
  }

  async create(name: string, folder: boolean): Promise<void> {
    const target = this.resolveNew(name);
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (folder) await fs.mkdir(target);
      else await fs.writeFile(target, '', { flag: 'wx' });
    } catch (error) {
      throw readable(error, name);
    }
  }

  async move(from: string, to: string): Promise<void> {
    const source = this.resolveNew(from);
    const target = this.resolveNew(to);
    if (to.startsWith(`${from}/`)) throw new BadRequestException('A folder cannot be moved into itself.');
    try {
      const info = await fs.lstat(source);
      const taken = await fs.lstat(target).catch(() => null);
      // The same file when only the case of its name changes.
      if (taken && !(taken.ino === info.ino && taken.dev === info.dev && from.toLowerCase() === to.toLowerCase())) throw new ConflictException(`"${to}" exists already.`);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(source, target);
    } catch (error) {
      throw readable(error, from);
    }
  }

  /** Of a link only the link itself. */
  async delete(name: string): Promise<void> {
    try {
      await fs.rm(this.resolveNew(name), { recursive: true, maxRetries: 3 });
    } catch (error) {
      throw readable(error, name);
    }
  }

  async stamp(name: string): Promise<string | null> {
    try {
      return stampOf(await fs.stat(this.resolve(name)));
    } catch {
      return null;
    }
  }

  /** Anything but the folder of the project. */
  private resolveNew(name: string): string {
    if (!name) throw new BadRequestException('Enter a name.');
    return this.resolve(name);
  }

  /** Not a folder, a device or a pipe. */
  private async regular(file: string, name: string): Promise<Stats> {
    const info = await fs.stat(file);
    if (!info.isFile()) throw new BadRequestException(`"${name}" is not a file.`);
    return info;
  }
}

function readable(error: unknown, name: string): Error {
  if (error instanceof HttpException) return error;
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT') return new NotFoundException(`"${name}" was not found.`);
  const known: Record<string, string> = {
    EACCES: `There is no permission for "${name}".`,
    EPERM: `The system does not allow this for "${name}". It may be read-only or in use.`,
    EROFS: 'The disk is read-only.',
    EBUSY: `"${name}" is in use by another program.`,
    EEXIST: `"${name}" exists already.`,
    ENOTDIR: `A part of the path "${name}" is not a folder.`,
    ENOSPC: 'The disk is full.',
    EXDEV: 'It cannot be moved to another disk.',
    ENAMETOOLONG: 'The name is too long.',
  };
  return new BadRequestException(known[code ?? ''] ?? message);
}
