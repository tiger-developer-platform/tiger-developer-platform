import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type { ManagedServer, ServerSettingField } from '@tiger-developer-platform/contracts';

import { BackupRegistry } from '../../core/backup/backup.registry';
import type { CredentialService } from '../../core/credentials/credential.service';
import { ItemCollectionsService } from '../../core/item-collections/item-collections.service';
import { StorageService } from '../../core/storage/storage.service';
import type { HttpProxyService } from '../http/proxy/http-proxy.service';
import { freePort, isFree, isOpen } from './ports';
import { kafkaRecipe, readChecksum, toProperties } from './recipes/kafka.recipe';
import { postgresqlRecipe } from './recipes/postgresql.recipe';
import { ServerLog } from './server-log';
import type { ServerContext, ServerRecipe } from './server-recipe';
import { ServersService } from './servers.service';
import { checkExtra, parseSettings } from './settings';
import { ServerSoftwareService } from './software.service';
import { compareVersions, newestFirst } from '../../core/software/versions';

const fields: ServerSettingField[] = [
  { name: 'size', label: 'Size', kind: 'number', default: 5, min: 1, max: 10 },
  { name: 'user', label: 'User', kind: 'text', default: 'me', maxLength: 10, required: true, fixed: true },
  { name: 'password', label: 'Password', kind: 'secret', maxLength: 10 },
  { name: 'auto', label: 'Auto', kind: 'toggle', default: true },
];

describe('Server settings', () => {
  it('fills in what is missing and refuses what is not valid', () => {
    expect(parseSettings(fields, {}, null)).toEqual({ size: 5, user: 'me', password: '', auto: true });
    for (const input of [{ size: 11 }, { size: 1.5 }, { size: '5' }, { user: ' ' }, { user: 'a\nb' }, { auto: 1 }, { password: 'x'.repeat(11) }, { other: 1 }, { __proto__x: 1 }]) {
      expect(() => parseSettings(fields, input as never, null)).toThrow();
    }
  });

  it('keeps secrets that are not given, and fixed fields', () => {
    const before = parseSettings(fields, { user: 'first', password: 'pw' }, null);
    expect(parseSettings(fields, { user: 'second', size: 7 }, before)).toEqual({ size: 7, user: 'first', password: 'pw', auto: true });
    expect(parseSettings(fields, { password: '' }, before).password).toBe('');
  });

  it('does not let configuration lines set what the app sets', () => {
    expect(() => checkExtra('a=1\n  Log.Dirs = /tmp', ['log.dirs'])).toThrow('Log.Dirs');
    expect(() => checkExtra("port 5433", ['port'])).toThrow('port');
    expect(() => checkExtra('# log.dirs=/tmp\nlog.dirs.x=1\n\n', ['log.dirs'])).not.toThrow();
  });
});

describe('Versions', () => {
  it('sorts by number', () => {
    expect(newestFirst(['3.9.1', '3.10.0', '4.0', '3.9.1'])).toEqual(['4.0', '3.10.0', '3.9.1']);
    expect(compareVersions('14.0', '14')).toBe(0);
  });
});

describe('Server log', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-log-'));
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true }));
  const levelOf = (line: string) => (line.startsWith('E ') ? 'error' : line.startsWith('I ') ? 'info' : null) as 'error' | 'info' | null;

  it('puts pieces together, gives continued lines the level before them, and comes back from the file', () => {
    const log = new ServerLog(directory, levelOf);
    log.app('Starting');
    const out = log.stream();
    const bytes = Buffer.from('I şehir\r\nE \u001b[31mbad\u001b[0m\n  at x\nI end');
    for (const byte of bytes) out.push(Buffer.from([byte]));
    out.end();
    const { lines, next } = log.after(0);
    expect(lines.map((line) => [line.level, line.text])).toEqual([['app', 'Starting'], ['info', 'I şehir'], ['error', 'E bad'], ['error', '  at x'], ['info', 'I end']]);
    expect(log.after(next)).toEqual({ lines: [], next });
    expect(log.after(next - 1).lines).toHaveLength(1);
    expect(log.after(next + 100).lines).toHaveLength(5);
    expect(log.lastError()).toBe('E bad');
    out.push(Buffer.from('E worse\nx.Exception: why\n  at y\n'));
    expect(log.lastError()).toBe('E bad\nE worse\nx.Exception: why');
    log.flush();
    expect(new ServerLog(directory, levelOf).after(0).lines.slice(0, 5)).toEqual(lines);
  });

  it('keeps the latest lines, without gaps in what it gives', () => {
    const log = new ServerLog(path.join(directory, 'many'), levelOf);
    const out = log.stream();
    out.push(Buffer.from('x\n'.repeat(20_000)));
    const first = log.after(0);
    expect(first.lines.length).toBe(5000);
    expect(log.after(first.next).lines[0]?.seq).toBe(first.next === 20_000 ? undefined : first.next + 1);
    expect(log.after(19_990).lines.map((line) => line.seq)).toEqual(Array.from({ length: 10 }, (_, i) => 19_991 + i));
    log.close();
  });
});

describe('Recipes', () => {
  it('reads the checksums of apache.org', () => {
    const hex = 'ab12'.repeat(32);
    const grouped = hex.toUpperCase().match(/.{8}/g)!.join(' ').replace(/(.{53}) /g, '$1\n      ');
    expect(readChecksum(`kafka_2.13-4.0.0.tgz: ${grouped}\n`, 'kafka_2.13-4.0.0.tgz')).toBe(hex);
    expect(readChecksum(`${hex}  kafka_2.13-4.0.0.tgz\n`, 'kafka_2.13-4.0.0.tgz')).toBe(hex);
    expect(() => readChecksum('<html>', 'x')).toThrow();
  });

  it('lists the versions that can be run, from whichever page answers', async () => {
    const page = '<a href="2.3.1/">2.3.1/</a><a href="2.4.0/">x</a><a href="3.9.1/">x</a><a href="4.10.0/">x</a><a href="4.2.0/">x</a><a href="KEYS">';
    expect(await kafkaRecipe.versions((url) => (url.includes('archive') ? Promise.reject(new Error('down')) : Promise.resolve(page)))).toEqual(['4.10.0', '4.2.0', '3.9.1', '2.4.0']);
    await expect(kafkaRecipe.versions(() => Promise.reject(new Error('down')))).rejects.toThrow('down');
  });

  it('uses the latest build of a PostgreSQL version', async () => {
    const read = (url: string) => Promise.resolve(url.endsWith('.sha256') ? `${'a'.repeat(64)}  file` : JSON.stringify(['18.6.0', '18.6.1', '18.7.0', '13.1.0', '19.0.0-beta1', 'v1'].map((name) => ({ name }))));
    expect(await postgresqlRecipe.versions(read)).toEqual(['18.7', '18.6']);
    const artifact = await postgresqlRecipe.artifact('18.6', read);
    expect(artifact.url).toContain('/18.6.1/postgresql-18.6.1-');
    expect(artifact.checksum.value).toBe('a'.repeat(64));
    await expect(postgresqlRecipe.artifact('18.5', read)).rejects.toThrow('18.5');
  });

  it('writes properties that Java reads as they were meant', () => {
    expect(toProperties({ 'log.dirs': 'C:\\Users\\Özgür' }, '# ş\na=b')).toContain('log.dirs=C:\\\\Users\\\\\\u00d6zg\\u00fcr\n\n# \\u015f\na=b');
  });

  it('runs Kafka before 3.3 with ZooKeeper, and later ones without', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-kafka-'));
    const ran: string[][] = [];
    const context = (version: string, more: object = {}): ServerContext => ({
      version, home: '/kafka', directory, port: 9092, extra: '', signal: new AbortController().signal, freePort: () => Promise.resolve(2181),
      settings: parseSettings(kafkaRecipe.product.fields, more as never, null), run: (command) => Promise.resolve(void ran.push(command.args)).then(() => ''),
    });
    const config = () => fs.readFileSync(path.join(directory, 'server.properties'), 'utf8');
    try {
      const helper = (await kafkaRecipe.prepare(context('2.8.2')))!;
      expect([helper.name, helper.port, helper.settled, ran.length]).toEqual(['ZooKeeper', 2181, undefined, 0]);
      expect(helper.command.args.slice(-2)).toEqual(['org.apache.zookeeper.server.quorum.QuorumPeerMain', path.join(directory, 'zookeeper.properties')]);
      expect(fs.readFileSync(path.join(directory, 'zookeeper.properties'), 'utf8')).toMatch(/clientPort=2181\nclientPortAddress=127\.0\.0\.1/);
      expect(config()).toContain('zookeeper.connect=127.0.0.1:2181');
      expect(config()).not.toMatch(/process\.roles|CONTROLLER/);

      // After a crash its old session has to end first.
      const meta = path.join(directory, 'data', 'meta.properties');
      fs.writeFileSync(meta, '#\nversion=0\nbroker.id=1\n');
      expect((await kafkaRecipe.prepare(context('2.8.2')))!.settled).toBeDefined();
      fs.writeFileSync(path.join(directory, 'data', '.kafka_cleanshutdown'), '');
      expect((await kafkaRecipe.prepare(context('2.8.2')))!.settled).toBeUndefined();
      await expect(kafkaRecipe.prepare(context('3.9.1'))).rejects.toThrow('runs with ZooKeeper');

      fs.rmSync(path.join(directory, 'data'), { recursive: true });
      expect(await kafkaRecipe.prepare(context('3.3.0'))).toBeUndefined();
      expect(config()).toContain('process.roles=broker,controller');
      expect(config()).not.toContain('zookeeper');
      expect(ran[0]).toContain('format');
      fs.writeFileSync(meta, 'version=1\nnode.id=1\n');
      await expect(kafkaRecipe.prepare(context('2.8.2'))).rejects.toThrow('runs without ZooKeeper');

      await expect(kafkaRecipe.prepare(context('2.3.1'))).rejects.toThrow('does not run with Java 21');
      expect(() => kafkaRecipe.command(context('3.9.1', { java: directory }))).toThrow('no Java');
      const java = path.join(directory, 'jdk', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
      fs.mkdirSync(path.dirname(java), { recursive: true });
      fs.writeFileSync(java, '');
      for (const folder of ['jdk', 'jdk/bin']) expect(kafkaRecipe.command(context('3.9.1', { java: path.join(directory, folder) })).file).toBe(java);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('knows the levels of their log lines', () => {
    expect(kafkaRecipe.levelOf('[2027-01-02 10:00:00,123] WARN something (kafka.X)')).toBe('warning');
    expect(kafkaRecipe.levelOf('java.lang.Error: x')).toBeNull();
    expect(postgresqlRecipe.levelOf('2027-01-02 10:00:00.123 +03 [12] LOG:  ready')).toBe('info');
    expect(postgresqlRecipe.levelOf('2027-01-02 10:00:00.123 +03 [12] FATAL:  no')).toBe('error');
    expect(postgresqlRecipe.levelOf('2027-01-02 10:00:00.123 +03 [12] DETAIL:  why')).toBeNull();
  });
});

// The fake server is run by Node.js, and packed with the system's tar.
describe('Running servers', () => {
  const previous = process.env.TIGER_DATA_DIR;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger servers ş-'));
  const archive = path.join(root, 'fake-1.0.tgz');
  const SERVER = `
    const fs = require('fs');
    const [, , port, mode] = process.argv;
    console.log('I hello ' + process.env.FAKE + ' ' + (process.env.TIGER_SECRET || 'clean'));
    if (mode === 'crash') { console.error('E no luck'); process.exit(3); }
    const server = require('net').createServer((s) => { s.on('error', () => {}); s.on('data', (d) => { if (String(d) === 'die') process.exit(9); }); });
    setTimeout(() => server.listen(+port, '127.0.0.1'), mode === 'slow' ? 60000 : 50);
    process.on('SIGTERM', () => { if (mode === 'stubborn') return; console.log('I bye'); process.exit(0); });
  `;
  let web: http.Server;
  let base = '';
  let served: Buffer;
  let hang = false;
  let breaks = 0;
  let requests = 0;
  let checksum = '';
  let mode = '';
  let companion = '';
  let refused = false;
  let storage: StorageService;
  let service: ServersService;
  let software: ServerSoftwareService;

  const recipe: ServerRecipe = {
    product: { id: 'fake', name: 'Fake', description: '', source: '', archives: 'Choose fake.tgz.', installations: 'Choose the one with VERSION.', note: null, fields, extra: { label: '', hint: '', placeholder: '' } },
    defaultPort: 21_000,
    reserved: ['port'],
    stopSignal: 'SIGTERM',
    versions: () => Promise.resolve(['1.1', '1.0']),
    artifact: () => Promise.resolve({ url: `${base}/missing`, fallbackUrl: `${base}/file`, file: 'fake.tgz', checksum: { algorithm: 'sha256', value: checksum } }),
    inspect: (home) => Promise.resolve(fs.existsSync(path.join(home, 'VERSION')) ? fs.readFileSync(path.join(home, 'VERSION'), 'utf8') : null),
    prepare: async (context) => {
      fs.writeFileSync(path.join(context.directory, 'made'), JSON.stringify(context.settings));
      await context.run({ file: process.execPath, args: ['-e', 'console.log("I prepared")'] });
      if (!companion) return;
      const port = await context.freePort();
      return { name: 'Helper', port, command: { file: process.execPath, args: [path.join(context.home, 'server.js'), String(port), companion] }, settled: async () => void (await context.run({ file: process.execPath, args: ['-e', 'console.log("I settled")'] })) };
    },
    command: ({ home, port }) => ({ file: process.execPath, args: [path.join(home, 'server.js'), String(port), mode], env: { FAKE: 'yes' } }),
    levelOf: (line) => (line.startsWith('E ') ? 'error' : line.startsWith('I ') ? 'info' : null),
    connection: ({ port }) => [{ label: 'Address', value: `localhost:${port}` }],
  };
  const make = () => new ServersService(storage, { getSecret: () => Buffer.alloc(32, 7).toString('base64'), saveSecret: () => undefined } as unknown as CredentialService, new BackupRegistry(), software, new ItemCollectionsService(storage), [recipe]);
  const until = async (id: string, check: (server: ManagedServer) => boolean) => {
    for (let i = 0; i < 400; i++) {
      const server = service.get(id);
      if (check(server)) return server;
      await delay(25);
    }
    throw new Error(`It stays ${JSON.stringify(service.get(id))}\n${JSON.stringify(service.log(id, 0).lines)}`);
  };
  const create = async (more: object = {}) => service.create({ product: 'fake', name: 'One', port: await freePort(), settings: { password: 'pw' }, extra: '', version: '1.0', ...more });
  const texts = (id: string) => service.log(id, 0).lines.map((line) => line.text);
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  beforeAll(async () => {
    const files = path.join(root, 'fake-1.0');
    fs.mkdirSync(files);
    fs.writeFileSync(path.join(files, 'VERSION'), '1.0');
    fs.writeFileSync(path.join(files, 'server.js'), SERVER);
    execFileSync('tar', ['-czf', archive, '-C', root, 'fake-1.0']);
    web = http.createServer((request, response) => {
      if (request.url === '/missing') return void response.writeHead(404).end();
      if (refused) return void response.writeHead(403).end();
      requests++;
      const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0);
      const rest = served.subarray(from);
      response.writeHead(from ? 206 : 200, { 'content-length': rest.length });
      if (breaks-- > 0) return void response.write(rest.subarray(0, 100), () => setTimeout(() => response.destroy(), 20));
      if (hang) response.write(served.subarray(0, 10));
      else response.end(rest);
    });
    await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(web.address() as net.AddressInfo).port}`;
  });
  beforeEach(() => {
    process.env.TIGER_DATA_DIR = fs.mkdtempSync(path.join(root, 'data '));
    process.env.TIGER_SECRET = 'leaked';
    served = fs.readFileSync(archive);
    checksum = createHash('sha256').update(served).digest('hex');
    requests = 0;
    hang = false;
    breaks = 0;
    mode = '';
    companion = '';
    refused = false;
    storage = new StorageService();
    storage.onModuleInit();
    software = new ServerSoftwareService(storage, { dispatcher: () => undefined } as unknown as HttpProxyService);
    software.onModuleInit();
    service = make();
    service.onModuleInit();
  });
  afterEach(async () => {
    await service.onModuleDestroy();
    storage.onModuleDestroy();
  });
  afterAll(() => {
    web.closeAllConnections();
    web.close();
    delete process.env.TIGER_SECRET;
    if (previous === undefined) delete process.env.TIGER_DATA_DIR;
    else process.env.TIGER_DATA_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('downloads, starts, restarts, stops and deletes a server', async () => {
    const { id, port, state } = await create();
    expect(state).toBe('installing');
    const running = await until(id, (server) => server.state === 'running');
    expect(await isOpen(port)).toBe(true);
    expect(running).toMatchObject({ version: '1.0', savedSecrets: ['password'], restartNeeded: false, problem: null, progress: null });
    expect(running.settings).toEqual({ size: 5, user: 'me', auto: true });
    expect(service.secret(id, 'password')).toBe('pw');
    expect(() => service.secret(id, 'user')).toThrow();
    expect(JSON.parse(fs.readFileSync(path.join(running.directory, 'made'), 'utf8'))).toMatchObject({ password: 'pw' });
    // What is the app's own is not passed on.
    expect(texts(id)).toEqual(expect.arrayContaining(['I prepared', 'I hello yes clean', 'Fake is ready']));
    expect(() => service.start(id)).toThrow('running');

    const changed = await freePort();
    expect(service.update(id, { name: 'Two', port, settings: { size: 5 }, extra: '' }).restartNeeded).toBe(false);
    expect(service.update(id, { name: 'Two', port: changed, settings: { size: 6, user: 'x' }, extra: '' })).toMatchObject({ restartNeeded: true, settings: { size: 6, user: 'me' } });
    await service.restart(id);
    await until(id, (server) => server.state === 'running' && !server.restartNeeded);
    expect([await isOpen(port), await isOpen(changed)]).toEqual([false, true]);

    await service.stop(id);
    expect(service.get(id)).toMatchObject({ state: 'stopped', pid: null, startedAt: null });
    expect(texts(id)).toContain('I bye');
    expect(requests).toBe(1);
    await service.remove(id);
    expect(service.list()).toEqual([]);
    expect([fs.existsSync(running.directory), software.installed(recipe).length]).toEqual([false, 0]);
  });

  it('shares one download, and keeps the files while another server needs them', async () => {
    const [one, two] = [await create(), await create({ name: 'Two' })];
    await Promise.all([one, two].map(({ id }) => until(id, (server) => server.state === 'running')));
    expect(requests).toBe(1);
    await service.remove(one.id);
    expect(software.installed(recipe)).toEqual(['1.0']);
    await service.restart(two.id);
    await until(two.id, (server) => server.state === 'running');
  });

  it('refuses a file with another checksum', async () => {
    checksum = '0'.repeat(64);
    const { id } = await create();
    expect((await until(id, (server) => server.state === 'failed')).problem).toContain('checksum');
    expect(software.installed(recipe)).toEqual([]);
    expect(fs.readdirSync(path.join(software.root, 'work'))).toEqual([]);
  });

  it('stops a download that is cancelled', async () => {
    hang = true;
    const { id } = await create();
    await until(id, (server) => (server.progress?.done ?? 0) > 0);
    await service.stop(id);
    expect(service.get(id)).toMatchObject({ state: 'stopped', progress: null });
    hang = false;
    service.start(id);
    await until(id, (server) => server.state === 'running');
  });

  it('goes on with a download that broke off', async () => {
    breaks = 1;
    const { id } = await create();
    await until(id, (server) => server.state === 'running');
    expect(requests).toBe(2);
  });

  it('installs an archive of the user', async () => {
    const { id } = await create({ version: undefined, archive });
    expect((await until(id, (server) => server.state === 'running')).version).toBe('1.0');
    expect(requests).toBe(0);
    const wrong = path.join(root, 'wrong.tgz');
    execFileSync('tar', ['-czf', wrong, '-C', root, path.basename(archive)]);
    const other = await create({ name: 'Two', version: undefined, archive: wrong });
    expect((await until(other.id, (server) => server.state === 'failed')).problem).toContain('not an archive of Fake');
    await expect(create({ version: undefined, archive: '/nowhere/x.tgz' })).rejects.toThrow('no file');
    await expect(create({ archive })).rejects.toThrow('Choose a version');
  });

  it('runs an installation of the user, without changing or deleting it', async () => {
    const files = path.join(root, 'fake-1.0');
    const mine = path.join(root, 'mine');
    fs.cpSync(files, mine, { recursive: true });
    fs.mkdirSync(path.join(mine, 'bin'));
    const { id, version, home } = await create({ version: undefined, home: path.join(mine, 'bin') });
    expect([version, home]).toEqual(['1.0', mine]);
    await until(id, (server) => server.state === 'running');
    expect([requests, software.installed(recipe).length]).toEqual([0, 0]);
    await service.stop(id);
    fs.writeFileSync(path.join(mine, 'VERSION'), '1.2');
    service.start(id);
    expect((await until(id, (server) => server.state === 'running')).version).toBe('1.2');
    await service.stop(id);
    fs.renameSync(mine, `${mine}2`);
    service.start(id);
    expect((await until(id, (server) => server.state === 'failed')).problem).toContain('no folder');
    fs.renameSync(`${mine}2`, mine);
    await service.remove(id);
    expect(fs.readdirSync(mine).sort()).toEqual(['VERSION', 'bin', 'server.js']);
    // The folder around it, with the archive it came from.
    const around = fs.mkdtempSync(path.join(root, 'around-'));
    fs.cpSync(mine, path.join(around, 'fake'), { recursive: true });
    fs.writeFileSync(path.join(around, 'fake.tgz'), '');
    expect((await create({ name: 'Around', version: undefined, home: around })).home).toBe(path.join(around, 'fake'));
    await expect(create({ version: undefined, home: os.homedir() })).rejects.toThrow('Fake was not found');
    await expect(create({ version: undefined, home: 'mine' })).rejects.toThrow('full path');
    await expect(create({ home: mine })).rejects.toThrow('Choose a version');
  });

  it('gives a server another program, and keeps its data', async () => {
    refused = true;
    const mine = fs.mkdtempSync(path.join(root, 'mine-'));
    fs.cpSync(path.join(root, 'fake-1.0'), mine, { recursive: true });
    fs.writeFileSync(path.join(mine, 'VERSION'), '1.1');
    const { id, directory } = await create();
    expect((await until(id, (server) => server.state === 'failed')).problem).toMatch(/refused the request \(403\).*on this computer/);
    await expect(service.changeProgram(id, { home: os.homedir() })).rejects.toThrow('Fake was not found');
    await expect(service.changeProgram(id, {})).rejects.toThrow('Choose a version');
    expect(service.get(id).state).toBe('failed');
    expect(await service.changeProgram(id, { home: mine })).toMatchObject({ version: '1.1', home: mine, problem: null });
    const { pid } = await until(id, (server) => server.state === 'running');
    fs.writeFileSync(path.join(directory, 'kept'), '');

    // Back to the app's own files, while it runs.
    refused = false;
    await service.changeProgram(id, { version: '1.0' });
    expect(alive(pid!)).toBe(false);
    expect(await until(id, (server) => server.state === 'running')).toMatchObject({ version: '1.0', home: null, savedSecrets: ['password'] });
    await service.changeProgram(id, { home: mine });
    await until(id, (server) => server.state === 'running');
    expect([fs.existsSync(path.join(directory, 'kept')), software.installed(recipe)]).toEqual([true, ['1.0']]);
    await service.remove(id);
    expect([fs.existsSync(mine), software.installed(recipe)]).toEqual([true, []]);
  });

  it('does not count an installation of the user when it deletes its own files', async () => {
    const own = await create();
    const other = await create({ name: 'Two', version: undefined, home: path.join(root, 'fake-1.0') });
    await Promise.all([own, other].map(({ id }) => until(id, (server) => server.state === 'running')));
    await service.remove(other.id);
    expect(software.installed(recipe)).toEqual(['1.0']);
    await service.remove(own.id);
    expect(software.installed(recipe)).toEqual([]);
  });

  it('runs what a server needs next to it: started before, stopped after, and never alone', async () => {
    companion = 'helper';
    const { id } = await create();
    const pidOf = () => (service as unknown as { runtimes: Map<string, { companion: { child: { pid: number } } | null }> }).runtimes.get(id)!.companion?.child.pid;
    await until(id, (server) => server.state === 'running');
    expect(texts(id).filter((text) => /Starting Helper|settled|hello|is ready/.test(text))).toEqual(['Starting Helper', 'I hello undefined clean', 'I settled', 'I hello yes clean', 'Fake is ready']);
    let helper = pidOf()!;
    await service.stop(id);
    expect([alive(helper), pidOf()]).toEqual([false, undefined]);

    // The server dies: the helper ends.
    service.start(id);
    const { port, pid } = await until(id, (server) => server.state === 'running');
    helper = pidOf()!;
    net.connect(port, '127.0.0.1').on('error', () => undefined).end('die');
    await until(id, (server) => server.state === 'failed');
    expect([alive(pid!), alive(helper)]).toEqual([false, false]);

    // The helper dies: the server ends.
    service.start(id);
    const again = await until(id, (server) => server.state === 'running');
    process.kill(pidOf()!, 'SIGKILL');
    expect((await until(id, (server) => server.state === 'failed')).problem).toContain('Helper: It was ended from outside (SIGKILL)');
    await delay(50);
    expect(alive(again.pid!)).toBe(false);

    companion = 'crash';
    service.start(id);
    expect((await until(id, (server) => server.state === 'failed')).problem).toBe('Helper: It stopped with code 3.\nE no luck');
    companion = 'slow';
    service.start(id);
    await until(id, () => pidOf() !== undefined);
    helper = pidOf()!;
    await service.stop(id);
    expect([alive(helper), service.get(id).state]).toEqual([false, 'stopped']);
  }, 20_000);

  it('groups servers in collections', async () => {
    const collections = new ItemCollectionsService(storage);
    const [one, two] = [collections.create('servers', { name: ' Work ', color: '#60a5fa' }), collections.create('servers', { name: 'Home' })];
    expect(collections.list('servers')).toEqual([{ id: one.id, name: 'Work', color: '#60a5fa', sortOrder: 0 }, { id: two.id, name: 'Home', color: null, sortOrder: 1 }]);
    expect(collections.update('servers', two.id, { sortOrder: 0 })).toMatchObject({ name: 'Home', sortOrder: 0 });
    const foreign = collections.create('messaging', { name: 'Brokers' });
    expect(collections.list('servers')).toHaveLength(2);
    expect(() => collections.update('servers', foreign.id, { name: 'x' })).toThrow('deleted');
    const { id, collectionId } = await create({ collectionId: one.id });
    expect(collectionId).toBe(one.id);
    await expect(create({ name: 'Two', collectionId: foreign.id })).rejects.toThrow('deleted');
    expect(service.move(id, two.id).collectionId).toBe(two.id);
    expect(service.update(id, { name: 'New', port: await freePort(), settings: {}, extra: '' }).collectionId).toBe(two.id);
    collections.remove('servers', two.id);
    expect(service.get(id).collectionId).toBeNull();
  });

  it('tells why a server did not start or stopped', async () => {
    mode = 'crash';
    const { id, port } = await create();
    expect((await until(id, (server) => server.state === 'failed')).problem).toBe('It stopped with code 3.\nE no luck');
    mode = '';
    const blocker = net.createServer().listen(port, '127.0.0.1');
    await delay(50);
    service.start(id);
    expect((await until(id, (server) => server.state === 'failed')).problem).toContain(`Port ${port} is used`);
    await new Promise((resolve) => blocker.close(resolve));
    service.start(id);
    await until(id, (server) => server.state === 'running');
    net.connect(port, '127.0.0.1').on('error', () => undefined).end('die');
    expect((await until(id, (server) => server.state === 'failed')).problem).toContain('code 9');
    await expect(create({ port })).rejects.toThrow('"One"');
  });

  it('is not set up without the password that a backup left out', async () => {
    const { id } = await create();
    await until(id, (server) => server.state === 'running');
    await service.stop(id);
    storage.getDatabase().prepare("UPDATE managed_servers SET secrets_encrypted = 'of another computer'").run();
    service.start(id);
    expect((await until(id, (server) => server.state === 'failed')).problem).toContain('password was not in the backup');
    // Its data has the password already.
    fs.mkdirSync(path.join(service.get(id).directory, 'data'));
    service.start(id);
    await until(id, (server) => server.state === 'running');
  });

  it('can be stopped while it starts', async () => {
    mode = 'slow';
    const { id } = await create();
    const { pid } = await until(id, (server) => server.pid !== null);
    await service.stop(id);
    expect([service.get(id).state, alive(pid!)]).toEqual(['stopped', false]);
  });

  it('ends servers with the app, also one that does not listen', async () => {
    mode = 'stubborn';
    const { id, port } = await create();
    const { pid } = await until(id, (server) => server.state === 'running');
    await service.onModuleDestroy();
    await delay(50);
    expect([alive(pid!), await isFree(port)]).toEqual([false, true]);
  }, 15_000);

  // Windows: the job object of Node.js does this.
  (process.platform === 'win32' ? it.skip : it)('leaves no server behind when the app is killed', async () => {
    const script = `
      const { spawnGuarded } = require(${JSON.stringify(path.join(root, 'process.cjs'))});
      const child = spawnGuarded({ file: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] });
      console.log(child.pid);
      setInterval(() => {}, 1000);`;
    const ts = await import('typescript');
    const source = fs.readFileSync(path.join(process.cwd(), 'src/core/software/process.ts'), 'utf8');
    fs.writeFileSync(path.join(root, 'process.cjs'), ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText);
    const { spawn } = await import('node:child_process');
    const app = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pid = Number(await new Promise<string>((resolve) => app.stdout.once('data', (data) => resolve(String(data)))));
    expect(alive(pid)).toBe(true);
    app.kill('SIGKILL');
    for (let i = 0; i < 100 && alive(pid); i++) await delay(50);
    expect(alive(pid)).toBe(false);
  });
});
