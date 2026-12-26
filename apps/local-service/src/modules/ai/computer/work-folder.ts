import type { Stats } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** Largest file read or changed. */
const FILE_LIMIT = 5 * 1024 * 1024;
const ENTRY_LIMIT = 1000;

/** The folder a chat works in. Its files can be used, and nothing outside of it, also not through links. */
export class WorkFolder {
  private constructor(readonly root: string) {}

  static async open(folder: string): Promise<WorkFolder> {
    if (!path.isAbsolute(folder)) throw new Error('Choose the folder with its full path.');
    try {
      const root = await fs.realpath(folder);
      if ((await fs.stat(root)).isDirectory()) return new WorkFolder(root);
    } catch {
      // Reported below.
    }
    throw new Error(`The folder "${folder}" was not found. Choose another one for this chat.`);
  }

  /** The real path of a file or folder that may not exist yet. */
  async resolve(name: string): Promise<string> {
    if (name.includes('\0')) throw new Error('The path is not valid.');
    const wanted = path.resolve(this.root, name.replace(/^~(?=$|[\\/])/, os.homedir()));
    const missing: string[] = [];
    let existing = wanted;
    for (;;) {
      try {
        existing = await fs.realpath(existing);
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw readable(error, name);
        // A link to something that does not exist: writing would create it there.
        if (await fs.lstat(existing).catch(() => null)) throw new Error(`"${name}" is a link that leads nowhere.`);
        const parent = path.dirname(existing);
        if (parent === existing) throw readable(error, name);
        missing.unshift(path.basename(existing));
        existing = parent;
      }
    }
    const real = path.join(existing, ...missing);
    const relative = path.relative(this.root, real);
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`"${name}" is outside of the folder of this chat (${this.root}). The user can choose another folder.`);
    }
    return real;
  }

  /** Hidden files often hold keys and settings. */
  hidden(real: string): boolean {
    return path.relative(this.root, real).split(path.sep).some((part) => part.startsWith('.'));
  }

  async list(name: string): Promise<string> {
    const folder = await this.resolve(name);
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
      throw readable(error, name);
    });
    entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const lines = await Promise.all(
      entries.slice(0, ENTRY_LIMIT).map(async (entry) => {
        if (entry.isDirectory()) return `${entry.name}/`;
        if (entry.isSymbolicLink()) return `${entry.name} (link)`;
        const info = await fs.stat(path.join(folder, entry.name)).catch(() => null);
        return `${entry.name}${info ? ` (${info.size} bytes)` : ''}`;
      }),
    );
    if (entries.length > ENTRY_LIMIT) lines.push(`[${entries.length - ENTRY_LIMIT} more]`);
    return lines.join('\n') || 'The folder is empty.';
  }

  async read(name: string): Promise<string> {
    const file = await this.resolve(name);
    const info = await this.stat(file, name);
    if (!info) throw new Error(`"${name}" was not found.`);
    if (info.size > FILE_LIMIT) throw new Error(`"${name}" is too large (${info.size} bytes; the limit is ${FILE_LIMIT}).`);
    const data = await fs.readFile(file).catch((error: unknown) => {
      throw readable(error, name);
    });
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
      if (!text.includes('\0')) return text;
    } catch {
      // Reported below.
    }
    throw new Error(`"${name}" is not a UTF-8 text file.`);
  }

  async write(name: string, content: string): Promise<string> {
    const file = await this.resolve(name);
    const existed = await this.stat(file, name);
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    } catch (error) {
      throw readable(error, name);
    }
    return `${existed ? 'Replaced' : 'Created'} ${file}`;
  }

  async edit(name: string, from: string, to: string): Promise<string> {
    const text = await this.read(name);
    const at = text.indexOf(from);
    if (!from || at === -1) throw new Error(`The text to replace is not in "${name}". Read the file again.`);
    if (text.indexOf(from, at + 1) !== -1) throw new Error(`The text to replace is more than once in "${name}". Give more of the text around it.`);
    const file = await this.resolve(name);
    await fs.writeFile(file, text.slice(0, at) + to + text.slice(at + from.length)).catch((error: unknown) => {
      throw readable(error, name);
    });
    return `Changed ${file}`;
  }

  async create(name: string): Promise<string> {
    const folder = await this.resolve(name);
    const made = await fs.mkdir(folder, { recursive: true }).catch((error: unknown) => {
      throw readable(error, name);
    });
    return made ? `Created ${folder}` : `${folder} already exists.`;
  }

  /** Null when there is nothing; fails for anything but a file (a folder, a device, a pipe). */
  async stat(real: string, name: string): Promise<Stats | null> {
    const info = await fs.stat(real).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw readable(error, name);
    });
    if (info && !info.isFile()) throw new Error(`"${name}" is not a file.`);
    return info;
  }
}

function readable(error: unknown, name: string): Error {
  const { code, message } = error as NodeJS.ErrnoException;
  const known: Record<string, string> = {
    ENOENT: `"${name}" was not found.`,
    EACCES: `There is no permission for "${name}".`,
    EPERM: `The system does not allow access to "${name}".`,
    ENOTDIR: `A part of the path "${name}" is not a folder.`,
    EEXIST: `"${name}" exists and is not a folder.`,
    ENOSPC: 'The disk is full.',
  };
  return new Error(known[code ?? ''] ?? message);
}
