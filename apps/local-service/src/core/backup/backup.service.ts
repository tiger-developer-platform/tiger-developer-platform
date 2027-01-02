import { BadRequestException, ConflictException, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import type { BackupContents, BackupStatus, CreateBackupPayload, OpenedBackup } from '@tiger-developer-platform/contracts';
import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { CredentialService } from '../credentials/credential.service';
import { migrations } from '../storage/migrations';
import { StorageService } from '../storage/storage.service';
import { type BackupInfo, BackupFileError, isEncryptedBackup, readBackup, writeBackup } from './backup-file';
import { BackupRegistry } from './backup.registry';
import { cancelRestore, clearRestoreResult, isRestorePending, previousData, restoreResult, stagePrevious, stageRestore } from './pending-restore';

/** Largest backup that is read. */
const MAX_BACKUP_BYTES = 8 * 1024 ** 3;
const DATABASE_FILE = 'studio.sqlite';

/** Tables of runs and query history, emptied when they are left out (dependent rows first). */
const HISTORY_TABLES = ['load_run_samples', 'load_runs', 'http_scenario_runs', 'query_history', 'migration_runs'];

const COUNTED: Array<[table: string, one: string, many: string]> = [
  ['connection_profiles', 'connection', 'connections'],
  ['saved_queries', 'saved query', 'saved queries'],
  ['migration_mappings', 'data migration mapping', 'data migration mappings'],
  ['messaging_connections', 'messaging connection', 'messaging connections'],
  ['managed_servers', 'local server', 'local servers'],
  ['projects', 'project', 'projects'],
  ['run_configurations', 'run configuration', 'run configurations'],
  ['http_collections', 'HTTP collection', 'HTTP collections'],
  ['http_environments', 'environment', 'environments'],
  ['http_scenarios', 'test scenario', 'test scenarios'],
  ['load_plans', 'load test', 'load tests'],
  ['note_pages', 'note', 'notes'],
  ['ai_chats', 'AI chat', 'AI chats'],
  ['ai_mcp_servers', 'MCP server', 'MCP servers'],
];

const LATEST_SCHEMA = Math.max(...migrations.map((migration) => migration.version));

interface Opened {
  id: string;
  directory: string;
  /** Null until it is unlocked. */
  info: BackupInfo | null;
  contents: BackupContents | null;
}

/** Backs up everything the app keeps into one file, and prepares restoring one. */
@Injectable()
export class BackupService implements OnModuleInit, OnModuleDestroy {
  private opened: Opened | null = null;

  constructor(
    private readonly storage: StorageService,
    private readonly credentials: CredentialService,
    private readonly registry: BackupRegistry,
  ) {}

  private get directory() {
    return this.storage.getDataDirectory();
  }

  private get workFolder() {
    return path.join(this.directory, 'backup-work');
  }

  onModuleInit(): void {
    fs.rmSync(this.workFolder, { recursive: true, force: true });
  }

  onModuleDestroy(): void {
    this.close();
    fs.rmSync(this.workFolder, { recursive: true, force: true });
  }

  status(): BackupStatus {
    const result = restoreResult(this.directory);
    return { pending: isRestorePending(this.directory), result, previous: previousData(this.directory) };
  }

  clearResult(): void {
    clearRestoreResult(this.directory);
  }

  /** Writes a backup; the caller deletes its folder when it was sent. */
  async create(payload: CreateBackupPayload): Promise<{ file: string; directory: string }> {
    const password = payload.password || null;
    const directory = path.join(this.workFolder, randomUUID());
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    try {
      const snapshot = path.join(directory, DATABASE_FILE);
      await this.storage.getDatabase().backup(snapshot);
      const database = new Database(snapshot);
      try {
        // One file, without a write-ahead log next to it.
        database.pragma('journal_mode = DELETE');
        if (!payload.includeHistory) for (const table of HISTORY_TABLES) database.exec(`DELETE FROM ${table}`);
        // Also drops what deleted rows left in the file.
        database.exec('VACUUM');
      } finally {
        database.close();
      }
      const files = [{ name: DATABASE_FILE, source: snapshot }, ...this.registry.directories().flatMap((name) => this.filesUnder(name))].map((file) => ({ ...file, size: fs.statSync(file.source).size }));
      const info: BackupInfo = {
        createdAt: new Date().toISOString(),
        appVersion: payload.appVersion,
        schemaVersion: LATEST_SCHEMA,
        includesHistory: payload.includeHistory,
        settings: payload.settings,
        secrets: password ? this.secrets() : null,
        files: files.map(({ name, size }) => ({ name, size })),
      };
      const file = path.join(directory, 'backup.tigerbackup');
      await writeBackup(file, info, files.map(({ source }) => source), password);
      fs.rmSync(snapshot, { force: true });
      return { file, directory };
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }

  private secrets(): Record<string, string> {
    try {
      return Object.fromEntries(
        this.registry.accounts().flatMap((account) => {
          const secret = this.credentials.getSecret(account);
          return secret ? [[account, secret]] : [];
        }),
      );
    } catch (error) {
      throw new ServiceUnavailableException(`The passwords could not be read from the OS credential store: ${String(error)}`);
    }
  }

  private filesUnder(name: string): Array<{ name: string; source: string }> {
    const root = path.join(this.directory, name);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { withFileTypes: true, recursive: true }).flatMap((entry) => {
      if (!entry.isFile()) return [];
      const source = path.join(entry.parentPath, entry.name);
      return [{ name: path.relative(this.directory, source).split(path.sep).join('/'), source }];
    });
  }

  /** Takes a backup to look into; one without a password is read at once. */
  async open(body: Readable): Promise<OpenedBackup> {
    this.close();
    const opened: Opened = { id: randomUUID(), directory: path.join(this.workFolder, randomUUID()), info: null, contents: null };
    fs.mkdirSync(opened.directory, { recursive: true, mode: 0o700 });
    this.opened = opened;
    const file = path.join(opened.directory, 'upload');
    let size = 0;
    try {
      await pipeline(
        body,
        async function* (chunks: AsyncIterable<Buffer>) {
          for await (const chunk of chunks) {
            size += chunk.length;
            if (size > MAX_BACKUP_BYTES) throw new BadRequestException('The backup is larger than 8 GB.');
            yield chunk;
          }
        },
        fs.createWriteStream(file, { mode: 0o600 }),
      );
      if (isEncryptedBackup(file)) return { id: opened.id, contents: null };
      return { id: opened.id, contents: await this.read(opened, null) };
    } catch (error) {
      if (this.opened === opened) this.close();
      else fs.rmSync(opened.directory, { recursive: true, force: true });
      throw asBadRequest(error);
    }
  }

  async unlock(id: string, password: string): Promise<OpenedBackup> {
    const opened = this.openedBackup(id);
    try {
      return { id, contents: opened.contents ?? (await this.read(opened, password)) };
    } catch (error) {
      throw asBadRequest(error);
    }
  }

  private openedBackup(id: string): Opened {
    if (this.opened?.id !== id) throw new NotFoundException('The backup is not open any more: choose the file again.');
    return this.opened;
  }

  private async read(opened: Opened, password: string | null): Promise<BackupContents> {
    const target = path.join(opened.directory, 'files');
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    const info = await readBackup(path.join(opened.directory, 'upload'), target, password);
    const allowed = this.registry.directories();
    if (info.files.some((file) => file.name !== DATABASE_FILE && !allowed.includes(file.name.split('/')[0]))) throw new BackupFileError('The backup has files that do not belong to the app.');
    const counts = checkDatabase(path.join(target, DATABASE_FILE), this.storage.getDatabase());
    opened.info = info;
    opened.contents = { createdAt: info.createdAt, appVersion: info.appVersion, includesHistory: info.includesHistory, includesSecrets: info.secrets !== null, counts };
    return opened.contents;
  }

  /** Prepares the restore; it is made when the app starts again. */
  restore(id: string, previousSettings: Record<string, unknown>): BackupStatus {
    const opened = this.openedBackup(id);
    if (!opened.info) throw new ConflictException('Enter the password of the backup first.');
    const { info } = opened;
    const files = path.join(opened.directory, 'files');
    const database = path.join(opened.directory, DATABASE_FILE);
    fs.renameSync(path.join(files, DATABASE_FILE), database);
    // Entries of other programs or accounts the app does not know are never written.
    const secrets = Object.fromEntries(Object.entries(info.secrets ?? {}).filter(([account]) => /^((connection|http|ai)-[\w-]+|[a-z]+-vault-key)$/.test(account)));
    try {
      stageRestore(this.directory, this.credentials, { database, files, secrets, settings: info.settings, previousSettings });
    } catch (error) {
      cancelRestore(this.directory, this.credentials);
      throw new ServiceUnavailableException(`The restore could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.close();
    }
    return this.status();
  }

  /** Prepares going back to the data an earlier restore replaced. */
  restorePrevious(stamp: string, previousSettings: Record<string, unknown>): BackupStatus {
    if (!stagePrevious(this.directory, this.credentials, stamp, previousSettings)) throw new NotFoundException('The earlier data is not there any more.');
    return this.status();
  }

  cancel(): BackupStatus {
    cancelRestore(this.directory, this.credentials);
    return this.status();
  }

  close(): void {
    if (this.opened) fs.rmSync(this.opened.directory, { recursive: true, force: true });
    this.opened = null;
  }
}

const asBadRequest = (error: unknown) => (error instanceof BackupFileError ? new BadRequestException(error.message) : error);

/** Checks that a database is one of this app and can be opened by this version; returns what is in it. */
function checkDatabase(file: string, current: DatabaseType): string[] {
  if (!fs.existsSync(file)) throw new BackupFileError('The backup has no database.');
  let database: DatabaseType | null = null;
  try {
    database = new Database(file, { readonly: true });
    if (database.pragma('quick_check(1)', { simple: true }) !== 'ok') throw new BackupFileError('The database in the backup is damaged.');
    const version = database.pragma('user_version', { simple: true }) as number;
    if (version > LATEST_SCHEMA) throw new BackupFileError('The backup was made by a newer version of the app: update the app first.');
    const names = (from: DatabaseType, types: string) => (from.prepare(`SELECT name FROM sqlite_master WHERE type IN (${types})`).all() as Array<{ name: string }>).map((row) => row.name);
    const tables = new Set(names(database, "'table'"));
    if (!version || !tables.has('app_metadata') || !tables.has('connection_profiles')) throw new BackupFileError('The backup is not of this app.');
    // The app defines none that its own database does not have.
    const known = new Set(names(current, "'trigger', 'view'"));
    if (names(database, "'trigger', 'view'").some((name) => !known.has(name))) throw new BackupFileError('The database in the backup was changed outside the app.');
    return COUNTED.flatMap(([table, one, many]) => {
      if (!tables.has(table)) return [];
      const { count } = database!.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
      return count ? [`${count} ${count === 1 ? one : many}`] : [];
    });
  } catch (error) {
    throw error instanceof BackupFileError ? error : new BackupFileError('The database in the backup could not be read.');
  } finally {
    database?.close();
  }
}
