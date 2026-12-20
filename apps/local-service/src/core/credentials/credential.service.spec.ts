import { Entry } from '@napi-rs/keyring';

import { CredentialService } from './credential.service';

jest.mock('@napi-rs/keyring', () => {
  const store = new Map<string, string>();
  const key = (service: string, user: string) => `${user}.${service}`;
  const Entry = jest.fn((service: string, user: string) => ({
    setPassword: (secret: string) => store.set(key(service, user), secret),
    getPassword: () => store.get(key(service, user)) ?? null,
    deletePassword: () => store.delete(key(service, user)),
  }));
  (Entry as unknown as { withTarget: jest.Mock }).withTarget = jest.fn();
  return { Entry };
});

const EntryMock = Entry as unknown as jest.Mock & { withTarget: jest.Mock };

describe('CredentialService', () => {
  const platform = process.platform;
  const setPlatform = (value: NodeJS.Platform) =>
    Object.defineProperty(process, 'platform', { value, configurable: true });

  afterEach(() => {
    setPlatform(platform);
    EntryMock.mockClear();
  });

  it('names Windows entries tiger-developer-platform.connection-<id>', () => {
    setPlatform('win32');
    const service = new CredentialService();

    service.savePassword('abc', 'secret');
    service.saveSshSecret('abc', 'key');

    expect(EntryMock).toHaveBeenCalledWith('connection-abc', 'tiger-developer-platform');
    expect(EntryMock).toHaveBeenCalledWith('connection-abc-ssh', 'tiger-developer-platform');
    expect(service.getPassword('abc')).toBe('secret');
    expect(service.getSshSecret('abc')).toBe('key');
  });

  it('keeps the app name as the service on other platforms', () => {
    setPlatform('darwin');
    const service = new CredentialService();

    service.savePassword('def', 'secret');

    expect(EntryMock).toHaveBeenCalledWith('tiger-developer-platform', 'connection-def');
    expect(service.getPassword('def')).toBe('secret');
  });

  it('never uses Entry.withTarget, which stores an empty secret on Windows', () => {
    setPlatform('win32');
    const service = new CredentialService();

    service.savePassword('ghi', 'secret');
    service.getPassword('ghi');
    service.deletePassword('ghi');

    expect(EntryMock.withTarget).not.toHaveBeenCalled();
    expect(service.getPassword('ghi')).toBeNull();
  });

  it('moves secrets saved under the previous app name to the new one', () => {
    setPlatform('win32');
    const service = new CredentialService();
    new Entry('connection-old', 'tiger-database-studio').setPassword('legacy-secret');
    new Entry('http-env-1-token', 'tiger-database-studio').setPassword('legacy-token');

    expect(service.getPassword('old')).toBe('legacy-secret');
    // Now stored under the new name only.
    expect(new Entry('connection-old', 'tiger-developer-platform').getPassword()).toBe('legacy-secret');
    expect(new Entry('connection-old', 'tiger-database-studio').getPassword()).toBeNull();
    expect(service.getSecret('http-env-1-token')).toBe('legacy-token');

    service.deleteSecret('http-env-1-token');
    expect(service.getSecret('http-env-1-token')).toBeNull();
    expect(new Entry('http-env-1-token', 'tiger-database-studio').getPassword()).toBeNull();
    expect(service.getPassword('missing')).toBeNull();
  });

  it('deletes an old-name entry left next to the new one by an earlier version', () => {
    setPlatform('win32');
    const service = new CredentialService();
    new Entry('http-vault-key', 'tiger-database-studio').setPassword('key');
    new Entry('http-vault-key', 'tiger-developer-platform').setPassword('key');

    expect(service.getSecret('http-vault-key')).toBe('key');
    expect(new Entry('http-vault-key', 'tiger-database-studio').getPassword()).toBeNull();
    expect(new Entry('http-vault-key', 'tiger-developer-platform').getPassword()).toBe('key');

    // Later reads do not look at the old name again.
    EntryMock.mockClear();
    service.getSecret('http-vault-key');
    expect(EntryMock).not.toHaveBeenCalledWith('http-vault-key', 'tiger-database-studio');
  });
});
