import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { ForbiddenException } from '@nestjs/common';
import type { MessagingHeader, SaveMessagingConnectionPayload } from '@tiger-developer-platform/contracts';

import { BackupRegistry } from '../../core/backup/backup.registry';
import type { CredentialService } from '../../core/credentials/credential.service';
import { ItemCollectionsService } from '../../core/item-collections/item-collections.service';
import { StorageService } from '../../core/storage/storage.service';
import { MessagingConnectionsService } from './connections.service';
import { failureOf, looksLikeDeadLetter } from './failure';
import { matcher, toBytes, toCutData, toData } from './message-data';
import { MessagingController } from './messaging.controller';
import type { MessagingDriver } from './messaging-driver';

const header = (name: string, value: string | Buffer): MessagingHeader => ({ name, value: toData(Buffer.from(value)) });

describe('Message data', () => {
  it('shows text as text and everything else as base64, and gives the same bytes back', () => {
    for (const bytes of [Buffer.from('{"şehir":"İzmir"}'), Buffer.from('\ufefftext'), Buffer.from([0, 0, 0, 1, 2]), Buffer.from([0xff, 0xfe]), Buffer.alloc(0)]) {
      expect(toBytes(toData(bytes)).equals(bytes)).toBe(true);
    }
    expect(toData(Buffer.from('a\tb\r\n')).encoding).toBe('text');
    expect(toData(Buffer.from([0, 65])).encoding).toBe('base64');
  });

  it('cuts long values between characters', () => {
    expect(toCutData(Buffer.from('abc'), 3)).toEqual({ data: { encoding: 'text', data: 'abc' }, cut: false });
    expect(toCutData(Buffer.from('ab😀cd'), 4)).toEqual({ data: { encoding: 'text', data: 'ab' }, cut: true });
    expect(toCutData(Buffer.from('ab😀cd'), 6)).toEqual({ data: { encoding: 'text', data: 'ab😀' }, cut: true });
  });

  it('finds text in the chosen place, in whichever case', () => {
    const message = { key: Buffer.from('K-1'), value: Buffer.from('Hello'), headers: [[Buffer.from('trace'), Buffer.from('ABC')]] as Array<[Buffer, Buffer]> };
    expect(matcher({ text: 'hELLO', in: 'any' })(message)).toBe(true);
    expect(matcher({ text: 'hello', in: 'key' })(message)).toBe(false);
    expect(matcher({ text: 'k-1', in: 'key' })(message)).toBe(true);
    expect(matcher({ text: 'abc', in: 'headers' })(message)).toBe(true);
    expect(matcher({ text: 'trace', in: 'value' })(message)).toBe(false);
    expect(matcher(null)({ key: null, value: null, headers: [] })).toBe(true);
  });
});

describe('Failed messages', () => {
  it('knows error queues by their name', () => {
    for (const name of ['orders.DLQ', 'orders-dlt', 'orders.DLT', 'dead-letter.orders', 'orders_error', 'connect.errors']) expect([name, looksLikeDeadLetter(name)]).toEqual([name, true]);
    for (const name of ['orders', 'terrors', 'dltx', 'mirrors']) expect([name, looksLikeDeadLetter(name)]).toEqual([name, false]);
  });

  it('reads what Spring writes: binary numbers, and the cause before the outer error', () => {
    const offset = Buffer.alloc(8);
    offset.writeBigInt64BE(9_007_199_254_740_993n);
    const failure = failureOf([
      header('trace-id', 'abc'),
      header('kafka_dlt-original-topic', 'orders'),
      header('kafka_dlt-original-partition', Buffer.from([0, 0, 0, 2])),
      header('kafka_dlt-original-offset', offset),
      header('kafka_dlt-exception-cause-fqcn', 'java.lang.IllegalStateException'),
      header('kafka_dlt-exception-fqcn', 'ListenerExecutionFailedException'),
      header('kafka_dlt-exception-message', 'No stock'),
      header('kafka_dlt-original-timestamp', 'x'),
    ]);
    expect(failure).toMatchObject({ destination: 'orders', partition: 2, offset: '9007199254740993', type: 'java.lang.IllegalStateException', message: 'No stock' });
    expect(failure!.headers).toHaveLength(7);
    expect(failure!.headers).not.toContain('trace-id');
  });

  it('reads Connect and common names, and nothing from other messages', () => {
    expect(failureOf([header('__connect.errors.topic', 'in'), header('__connect.errors.offset', '41')])).toMatchObject({ destination: 'in', offset: '41' });
    expect(failureOf([header('X-Original-Topic', 'in'), header('error_message', 'bad')])).toMatchObject({ destination: 'in', message: 'bad' });
    expect(failureOf([header('constructor', 'x'), header('content-type', 'json')])).toBeNull();
  });
});

describe('Messaging connections', () => {
  let root: string;
  let storage: StorageService;
  let service: MessagingConnectionsService;
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const entries = new Map<string, string>();
  const send = jest.fn().mockResolvedValue({ sent: 1, positions: [] });
  const driver = {
    system: 'kafka',
    capabilities: { partitions: true, groups: true, keys: true, starts: ['newest'], readWarning: null, create: true },
    secretNames: ['password', 'key'],
    parseSettings: (input: unknown) => input,
    send,
  } as unknown as MessagingDriver;
  const payload = (more: Partial<SaveMessagingConnectionPayload> = {}) =>
    ({ name: 'Orders', system: 'kafka', environment: null, readOnly: false, settings: { brokers: ['a:9092'] }, secrets: { password: 'pw-1', key: 'key-1' }, ...more }) as SaveMessagingConnectionPayload;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-messaging-'));
    process.env.TIGER_DATA_DIR = root;
    entries.clear();
    send.mockClear();
    storage = new StorageService();
    storage.onModuleInit();
    const credentials = { getSecret: (account: string) => entries.get(account) ?? null, saveSecret: (account: string, secret: string) => void entries.set(account, secret), deleteSecret: (account: string) => void entries.delete(account) };
    service = new MessagingConnectionsService(storage, credentials as unknown as CredentialService, new BackupRegistry(), new ItemCollectionsService(storage), [driver]);
  });
  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('keeps secrets encrypted, and says only which are saved', () => {
    const saved = service.create(payload());
    expect(saved.savedSecrets).toEqual(['password', 'key']);
    expect(JSON.stringify(service.list())).not.toContain('pw-1');
    expect(JSON.stringify(storage.getDatabase().prepare('SELECT * FROM messaging_connections').all())).not.toContain('pw-1');
    expect(service.open(saved.id).target.secrets).toEqual({ password: 'pw-1', key: 'key-1' });
  });

  it('keeps secrets that were not sent, and removes empty ones', () => {
    const { id } = service.create(payload());
    service.update(id, payload({ name: 'New name', secrets: { key: '' } }));
    expect(service.open(id).target).toMatchObject({ name: 'New name', secrets: { password: 'pw-1' } });
    // A test before saving uses the saved ones too, and saves nothing.
    expect(service.prepare({ ...payload({ secrets: { key: 'key-2' } }), id }).target.secrets).toEqual({ password: 'pw-1', key: 'key-2' });
    expect(service.open(id).target.secrets).toEqual({ password: 'pw-1' });
  });

  it('can be saved again when its secrets cannot be read any more', () => {
    const { id } = service.create(payload());
    for (const account of entries.keys()) entries.set(account, Buffer.alloc(32, 7).toString('base64'));
    const again = new MessagingConnectionsService(storage, { getSecret: (account: string) => entries.get(account) ?? null, saveSecret: () => undefined } as unknown as CredentialService, new BackupRegistry(), new ItemCollectionsService(storage), [driver]);
    expect(() => again.open(id)).toThrow('cannot be read on this computer');
    expect(again.list()[0].savedSecrets).toEqual([]);
    again.update(id, payload({ secrets: { password: 'pw-2' } }));
    expect(again.open(id).target.secrets).toEqual({ password: 'pw-2' });
  });

  it('stays in its collection unless another one is given', () => {
    const collections = new ItemCollectionsService(storage);
    const [one, two] = ['Work', 'Test'].map((name) => collections.create('messaging', { name }).id);
    const { id } = service.create(payload({ collectionId: one }));
    expect(service.update(id, payload()).collectionId).toBe(one);
    expect(service.update(id, payload({ collectionId: two })).collectionId).toBe(two);
    expect(service.move(id, null).collectionId).toBeNull();
    expect(() => service.move(id, collections.create('servers', { name: 'Work' }).id)).toThrow('The collection was deleted');
    service.move(id, one);
    collections.remove('messaging', one);
    expect(service.list()[0].collectionId).toBeNull();
  });

  it('refuses unknown systems, secrets and deleted connections', () => {
    expect(() => service.create(payload({ system: 'other' as never }))).toThrow('cannot connect to "other"');
    expect(() => service.create(payload({ secrets: { token: 'x' } }))).toThrow('"token" is not valid');
    const { id } = service.create(payload());
    service.remove(id);
    expect(() => service.open(id)).toThrow('was deleted');
  });

  it('creates nothing over a read-only connection', async () => {
    const controller = new MessagingController(service);
    const body = { name: 'orders', partitions: null, replicas: null, properties: [] };
    await expect(controller.createDestination(service.create(payload({ readOnly: true })).id, body)).rejects.toThrow(ForbiddenException);
    await expect(controller.createDestination(service.create(payload()).id, body)).rejects.toThrow('Nothing can be created');
  });

  it('sends nothing over a read-only connection', async () => {
    const controller = new MessagingController(service);
    const body = { destination: 'orders', messages: [{ key: null, value: null, headers: [], partition: null }] };
    expect(() => controller.send(service.create(payload({ readOnly: true })).id, body)).toThrow(ForbiddenException);
    expect(send).not.toHaveBeenCalled();
    await controller.send(service.create(payload()).id, body);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
