import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpEnvironmentsService, secretAccount } from './http-environments.service';

describe('HttpEnvironmentsService', () => {
  let directory: string;
  let storage: StorageService;
  let service: HttpEnvironmentsService;
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;
  const originalDataDir = process.env.TIGER_DATA_DIR;

  beforeEach(() => {
    secrets.clear();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-http-env-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    service = new HttpEnvironmentsService(storage, credentials);
  });

  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const variable = (id: string, name: string, value: string, secret = false) => ({ id, name, value, enabled: true, secret });

  const storedJson = () =>
    (storage.getDatabase().prepare('SELECT variables_json FROM http_environments').get() as { variables_json: string })
      .variables_json;

  it('keeps secret values encrypted, with only the key in the credential store', () => {
    const long = 'x'.repeat(5000);
    const env = service.create({
      name: 'Dev',
      variables: [variable('1', 'baseUrl', 'http://localhost'), variable('2', 'token', 's3cret', true), variable('3', 'jwt', long, true)],
    });

    expect(env.variables.map((item) => item.value)).toEqual(['http://localhost', 's3cret', long]);
    expect(storedJson()).not.toContain('s3cret');
    expect(storedJson()).not.toContain(long);
    expect(storedJson()).toContain('"encrypted":"v1:');
    expect([...secrets.keys()]).toEqual(['http-vault-key']);
    expect(service.list()[0].variables.map((item) => item.value)).toEqual(['http://localhost', 's3cret', long]);
    expect(service.list()[0].variables[1]).not.toHaveProperty('encrypted');
  });

  it('drops secrets that are removed or made plain', () => {
    const env = service.create({ name: 'Dev', variables: [variable('1', 'a', 'x', true), variable('2', 'b', 'y', true)] });
    service.update(env.id, { name: 'Dev', variables: [variable('2', 'b', 'y', false)] });
    expect(storedJson()).not.toContain('encrypted');
    expect(service.list()[0].variables).toEqual([variable('2', 'b', 'y', false)]);
    service.delete(env.id);
    expect(service.list()).toEqual([]);
  });

  it('reads secrets of the earlier format and moves them when saved', () => {
    const env = service.create({ name: 'Dev', variables: [] });
    storage
      .getDatabase()
      .prepare('UPDATE http_environments SET variables_json = ? WHERE id = ?')
      .run(JSON.stringify([variable('1', 'token', '', true)]), env.id);
    secrets.set(secretAccount(env.id, '1'), 'old');

    expect(service.list()[0].variables[0].value).toBe('old');
    service.update(env.id, { name: 'Dev', variables: service.list()[0].variables });
    expect(secrets.has(secretAccount(env.id, '1'))).toBe(false);
    expect(service.list()[0].variables[0].value).toBe('old');
  });
});
