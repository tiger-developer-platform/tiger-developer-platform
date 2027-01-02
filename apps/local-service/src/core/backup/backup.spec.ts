import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';

import type { CredentialService } from '../credentials/credential.service';
import { StorageService } from '../storage/storage.service';
import { BackupRegistry } from './backup.registry';
import { BackupService } from './backup.service';
import { type BackupInfo, readBackup, writeBackup } from './backup-file';
import { applyPendingRestore } from './pending-restore';

/** A credential store in memory. */
class MemoryStore {
  readonly entries = new Map<string, string>();
  getSecret = (account: string) => this.entries.get(account) ?? null;
  saveSecret = (account: string, secret: string) => void this.entries.set(account, secret);
  deleteSecret = (account: string) => void this.entries.delete(account);
}

describe('Backups', () => {
  let root: string;
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const started: Array<{ stop: () => void }> = [];

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-backup-'));
  });

  afterEach(() => {
    for (const app of started.splice(0)) app.stop();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** The service of one computer: its data folder and credential store. */
  const start = (name: string, store: MemoryStore) => {
    const directory = path.join(root, name);
    process.env.TIGER_DATA_DIR = directory;
    fs.mkdirSync(directory, { recursive: true });
    applyPendingRestore(directory, () => store);
    const storage = new StorageService();
    storage.onModuleInit();
    const registry = new BackupRegistry();
    registry.register({ accounts: () => ['http-vault-key', 'messaging-vault-key', 'connection-a', 'another-program'], directories: ['drivers'] });
    const backups = new BackupService(storage, store as unknown as CredentialService, registry);
    backups.onModuleInit();
    let stopped = false;
    const app = {
      directory,
      backups,
      db: storage.getDatabase(),
      // The data folder is read from the environment each time it is used.
      use: () => void (process.env.TIGER_DATA_DIR = directory),
      stop: () => {
        if (stopped) return;
        stopped = true;
        process.env.TIGER_DATA_DIR = directory;
        backups.onModuleDestroy();
        storage.onModuleDestroy();
      },
    };
    started.push(app);
    return app;
  };

  const addScenario = (app: ReturnType<typeof start>, name: string) => app.db.prepare(`INSERT INTO http_scenarios (id, name, definition_json) VALUES (?, ?, '{}')`).run(name, name);
  const scenarios = (app: ReturnType<typeof start>) => (app.db.prepare('SELECT name FROM http_scenarios ORDER BY name').all() as Array<{ name: string }>).map((row) => row.name);
  const payload = (password: string, includeHistory = true) => ({ password, includeHistory, settings: { 'tiger.settings': { theme: 'light' } }, appVersion: '1.0.0' });

  it('moves everything to another computer, and back again', async () => {
    const [oldStore, newStore] = [new MemoryStore(), new MemoryStore()];
    const from = start('old', oldStore);
    addScenario(from, 'Checkout');
    fs.mkdirSync(path.join(from.directory, 'drivers/d1'), { recursive: true });
    fs.writeFileSync(path.join(from.directory, 'drivers/d1/x.jar'), Buffer.alloc(200_000, 7));
    oldStore.saveSecret('http-vault-key', 'old-key');
    oldStore.saveSecret('messaging-vault-key', 'messages');
    oldStore.saveSecret('another-program', 'not ours');
    oldStore.saveSecret('connection-a', 'pa$$');
    const created = await from.backups.create(payload('correct horse'));
    const bytes = fs.readFileSync(created.file);
    from.stop();

    let to = start('new', newStore);
    addScenario(to, 'Already here');
    newStore.saveSecret('http-vault-key', 'new-key');
    const opened = await to.backups.open(Readable.from([bytes.subarray(0, 5000), bytes.subarray(5000)]));
    expect(opened.contents).toBeNull();
    expect(() => to.backups.restore(opened.id, {})).toThrow(/password/);
    await expect(to.backups.unlock(opened.id, 'wrong')).rejects.toThrow(/password is wrong/);
    const { contents } = await to.backups.unlock(opened.id, 'correct horse');
    expect(contents).toMatchObject({ appVersion: '1.0.0', includesSecrets: true, counts: ['1 test scenario'] });
    expect(to.backups.restore(opened.id, { 'tiger.settings': { theme: 'dark' } }).pending).toBe(true);
    // Nothing changes until the next start.
    expect(scenarios(to)).toEqual(['Already here']);
    expect(newStore.getSecret('http-vault-key')).toBe('new-key');
    to.stop();

    to = start('new', newStore);
    expect(scenarios(to)).toEqual(['Checkout']);
    expect(newStore.getSecret('http-vault-key')).toBe('old-key');
    expect(newStore.getSecret('messaging-vault-key')).toBe('messages');
    expect(newStore.getSecret('another-program')).toBeFalsy();
    expect(newStore.getSecret('connection-a')).toBe('pa$$');
    expect(fs.statSync(path.join(to.directory, 'drivers/d1/x.jar')).size).toBe(200_000);
    const status = to.backups.status();
    expect(status).toMatchObject({ pending: false, result: { ok: true, settings: { 'tiger.settings': { theme: 'light' } } } });
    expect([...newStore.entries.keys()].filter((name) => name.startsWith('restore-pending'))).toEqual([]);
    expect(fs.readdirSync(to.directory).filter((name) => name.startsWith('restore'))).toEqual(['restore-result.json']);

    to.backups.restorePrevious(status.previous[0].stamp, {});
    to.stop();
    to = start('new', newStore);
    expect(scenarios(to)).toEqual(['Already here']);
    expect(newStore.getSecret('http-vault-key')).toBe('new-key');
    expect(to.backups.status().result?.settings).toEqual({ 'tiger.settings': { theme: 'dark' } });
    // Both sets of data are still there.
    expect(to.backups.status().previous).toHaveLength(2);
  });

  it('holds no secrets without a password, and can leave out the history', async () => {
    const store = new MemoryStore();
    store.saveSecret('connection-a', 'pa$$');
    const app = start('a', store);
    app.db.prepare(`INSERT INTO load_plans (id, name, config_json) VALUES ('p', 'P', '{}')`).run();
    const { file, directory } = await app.backups.create(payload('', false));
    const target = path.join(root, 'out');
    fs.mkdirSync(target);
    const info = await readBackup(file, target, null);
    expect(info).toMatchObject({ secrets: null, includesHistory: false });
    expect(fs.readdirSync(directory)).toEqual(['backup.tigerbackup']);
    const opened = await app.backups.open(fs.createReadStream(file));
    expect(opened.contents).toMatchObject({ includesSecrets: false, counts: ['1 load test'] });
    app.backups.restore(opened.id, {});
    expect(app.backups.cancel()).toMatchObject({ pending: false });
    expect(fs.existsSync(path.join(app.directory, 'restore.sqlite'))).toBe(false);
  });

  it('refuses files that are not backups, are damaged or are newer', async () => {
    const app = start('a', new MemoryStore());
    const open = (bytes: Buffer) => app.backups.open(Readable.from([bytes]));
    await expect(open(Buffer.from('hello'))).rejects.toThrow(/not a backup/);
    const { file } = await app.backups.create(payload(''));
    const bytes = fs.readFileSync(file);
    await expect(open(bytes.subarray(0, bytes.length - 500))).rejects.toThrow(/damaged|not complete/);

    const info = (files: BackupInfo['files']): BackupInfo => ({ createdAt: '', appVersion: '', schemaVersion: 1, includesHistory: true, settings: {}, secrets: null, files });
    const source = path.join(root, 'evil');
    fs.writeFileSync(source, 'evil');
    for (const name of ['../evil', 'drivers/../../evil', '/evil', 'other/evil']) {
      const target = path.join(root, 'evil.tigerbackup');
      await writeBackup(target, info([{ name, size: 4 }]), [source], null);
      await expect(app.backups.open(fs.createReadStream(target))).rejects.toThrow(/not allowed|do not belong/);
    }

    const newer = path.join(root, 'newer');
    const { default: Database } = await import('better-sqlite3');
    await app.db.backup(newer);
    const database = new Database(newer);
    database.pragma('journal_mode = DELETE');
    database.pragma('user_version = 9999');
    database.close();
    const target = path.join(root, 'newer.tigerbackup');
    await writeBackup(target, info([{ name: 'studio.sqlite', size: fs.statSync(newer).size }]), [newer], null);
    await expect(app.backups.open(fs.createReadStream(target))).rejects.toThrow(/newer version/);
    expect(app.backups.status().pending).toBe(false);
  });

  it('keeps the data when the restore fails', async () => {
    const store = new MemoryStore();
    let app = start('a', store);
    addScenario(app, 'Mine');
    store.saveSecret('connection-a', 'first');
    const { file } = await app.backups.create(payload('pw'));
    addScenario(app, 'Later');
    store.saveSecret('connection-a', 'second');
    const opened = await app.backups.open(fs.createReadStream(file));
    await app.backups.unlock(opened.id, 'pw');
    app.backups.restore(opened.id, {});
    app.stop();
    // The store stops working after the entry was replaced.
    const { saveSecret } = store;
    let writes = 0;
    store.saveSecret = (account, secret) => {
      if (account === 'connection-a' && ++writes === 1) {
        saveSecret(account, secret);
        throw new Error('locked');
      }
      return saveSecret(account, secret);
    };
    app = start('a', store);
    expect(scenarios(app)).toEqual(['Later', 'Mine']);
    expect(store.getSecret('connection-a')).toBe('second');
    expect(app.backups.status()).toMatchObject({ pending: false, result: { ok: false, message: 'locked', settings: null } });
  });
});
