import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Readable, type Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

/*
 * A backup is one file:
 *
 *   "TIGERBK1"  0            gzip(body)
 *   "TIGERBK1"  1  salt  iv  AES-256-GCM(gzip(body))  tag
 *
 * The body is the length of the information (4 bytes), the information as
 * JSON, then the bytes of its files one after the other. Everything is
 * streamed: neither side holds the data in memory.
 */

const MAGIC = Buffer.from('TIGERBK1');
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_INFO_BYTES = 64 * 1024 * 1024;

export interface BackupInfo {
  createdAt: string;
  appVersion: string;
  /** Migration the database is at. */
  schemaVersion: number;
  includesHistory: boolean;
  /** Settings kept by the UI, as it gave them. */
  settings: Record<string, unknown>;
  /** Entries of the OS credential store (only in backups with a password). */
  secrets: Record<string, string> | null;
  files: Array<{ name: string; size: number }>;
}

export class BackupFileError extends Error {}

const deriveKey = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 32, { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key)));
  });

/** Writes a backup; `sources` are the paths of `info.files`, in the same order. */
export async function writeBackup(target: string, info: BackupInfo, sources: string[], password: string | null): Promise<void> {
  if (info.secrets && !password) throw new Error('Secrets are only written with a password.');
  const [salt, iv] = [randomBytes(SALT_BYTES), randomBytes(IV_BYTES)];
  const header = password ? Buffer.concat([MAGIC, Buffer.from([1]), salt, iv]) : Buffer.concat([MAGIC, Buffer.from([0])]);
  fs.writeFileSync(target, header, { mode: 0o600 });

  async function* body() {
    const json = Buffer.from(JSON.stringify(info));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length);
    yield length;
    yield json;
    for (const [index, source] of sources.entries()) {
      let size = 0;
      for await (const chunk of fs.createReadStream(source) as AsyncIterable<Buffer>) {
        size += chunk.length;
        yield chunk;
      }
      if (size !== info.files[index].size) throw new Error(`${info.files[index].name} changed while it was read.`);
    }
  }

  const cipher = password ? createCipheriv('aes-256-gcm', await deriveKey(password, salt), iv).setAAD(header) : null;
  const steps: Transform[] = [createGzip(), ...(cipher ? [cipher] : [])];
  await pipeline([Readable.from(body()), ...steps, fs.createWriteStream(target, { flags: 'a' })]);
  if (cipher) fs.appendFileSync(target, cipher.getAuthTag());
}

function readHeader(source: string): { encrypted: boolean; header: Buffer; size: number } {
  const handle = fs.openSync(source, 'r');
  try {
    const { size } = fs.fstatSync(handle);
    const longest = Buffer.alloc(MAGIC.length + 1 + SALT_BYTES + IV_BYTES);
    const read = fs.readSync(handle, longest, 0, longest.length, 0);
    const flag = longest[MAGIC.length];
    if (read < longest.length || !longest.subarray(0, MAGIC.length).equals(MAGIC) || flag > 1) throw new BackupFileError('This is not a backup of Tiger Developer Platform.');
    return { encrypted: flag === 1, header: flag === 1 ? longest : longest.subarray(0, MAGIC.length + 1), size };
  } finally {
    fs.closeSync(handle);
  }
}

/** Whether the file is a backup with a password; throws when it is not a backup. */
export const isEncryptedBackup = (source: string) => readHeader(source).encrypted;

/** Where a file of a backup goes under `directory`; names that lead out of it are refused. */
function targetOf(directory: string, name: string): string {
  const parts = name.split('/');
  if (!name || parts.some((part) => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) throw new BackupFileError(`The backup has a file with a name that is not allowed: ${name}`);
  return path.join(directory, ...parts);
}

/** Extracts the files of a backup into `directory` and returns its information. */
export async function readBackup(source: string, directory: string, password: string | null): Promise<BackupInfo> {
  const { encrypted, header, size } = readHeader(source);
  if (encrypted && !password) throw new BackupFileError('The backup has a password.');
  let info: BackupInfo | null = null;

  const extract = async (chunks: AsyncIterable<Buffer>) => {
    let pending: Buffer[] = [];
    let held = 0;
    let needed = 4;
    let length: number | null = null;
    let index = -1;
    let remaining = 0;
    let output: number | null = null;
    /** Opens the next file that has bytes. */
    const next = () => {
      if (output !== null) fs.closeSync(output);
      output = null;
      while (remaining === 0 && ++index < info!.files.length) {
        const file = info!.files[index];
        const target = targetOf(directory, file.name);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        output = fs.openSync(target, 'wx', 0o600);
        remaining = file.size;
        if (remaining === 0) {
          fs.closeSync(output);
          output = null;
        }
      }
    };
    try {
      for await (let chunk of chunks) {
        while (!info) {
          pending.push(chunk);
          held += chunk.length;
          if (held < needed) break;
          const all = Buffer.concat(pending);
          chunk = all.subarray(needed);
          pending = [];
          held = 0;
          if (length === null) {
            length = all.readUInt32BE(0);
            if (length > MAX_INFO_BYTES) throw new BackupFileError('The backup is damaged.');
            needed = length;
          } else {
            info = checkInfo(JSON.parse(all.subarray(0, needed).toString('utf8')));
            next();
          }
        }
        while (info && chunk.length) {
          if (output === null) throw new BackupFileError('The backup is damaged.');
          const part = chunk.subarray(0, remaining);
          fs.writeSync(output, part);
          remaining -= part.length;
          chunk = chunk.subarray(part.length);
          if (remaining === 0) next();
        }
      }
    } finally {
      if (output !== null) fs.closeSync(output);
    }
    if (!info || remaining > 0 || index < info.files.length) throw new BackupFileError('The backup is not complete.');
  };

  try {
    if (!encrypted) {
      await pipeline(fs.createReadStream(source, { start: header.length }), createGunzip(), extract);
    } else {
      const end = size - TAG_BYTES;
      if (end <= header.length) throw new BackupFileError('The backup is not complete.');
      const tag = Buffer.alloc(TAG_BYTES);
      const handle = fs.openSync(source, 'r');
      fs.readSync(handle, tag, 0, TAG_BYTES, end);
      fs.closeSync(handle);
      const at = MAGIC.length + 1;
      const decipher = createDecipheriv('aes-256-gcm', await deriveKey(password!, header.subarray(at, at + SALT_BYTES)), header.subarray(at + SALT_BYTES)).setAAD(header);
      decipher.setAuthTag(tag);
      await pipeline(fs.createReadStream(source, { start: header.length, end: end - 1 }), decipher, createGunzip(), extract);
    }
  } catch (error) {
    // Wrong bytes show up as unzip or JSON errors before the tag is checked.
    if (encrypted) throw new BackupFileError('The password is wrong, or the backup is damaged.');
    throw error instanceof BackupFileError ? error : new BackupFileError('The backup is damaged.');
  }
  return info!;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function checkInfo(value: unknown): BackupInfo {
  const files = isObject(value) && Array.isArray(value.files) ? value.files : null;
  if (!isObject(value) || !files || !files.every((file) => isObject(file) && typeof file.name === 'string' && Number.isSafeInteger(file.size) && (file.size as number) >= 0)) {
    throw new BackupFileError('The backup is damaged.');
  }
  return {
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    appVersion: typeof value.appVersion === 'string' ? value.appVersion : '',
    schemaVersion: typeof value.schemaVersion === 'number' ? value.schemaVersion : 0,
    includesHistory: value.includesHistory === true,
    settings: isObject(value.settings) ? value.settings : {},
    secrets: isObject(value.secrets) ? Object.fromEntries(Object.entries(value.secrets).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : null,
    files: files as BackupInfo['files'],
  };
}
