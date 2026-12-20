import { X509Certificate } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TLSSocket } from 'node:tls';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpClientService } from '../http-client.service';
import { HttpCertificatesService } from './http-certificates.service';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name));

describe('HttpCertificatesService', () => {
  let directory: string;
  let storage: StorageService;
  let certificates: HttpCertificatesService;
  let client: HttpClientService;
  let server: Server;
  let port: number;
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;

  const pem = { kind: 'pem' as const, cert: fixture('client-cert.pem').toString(), key: fixture('client-key.pem').toString() };

  beforeAll(async () => {
    // Asks for a client certificate signed by the test CA and answers with its subject.
    server = createServer(
      {
        cert: fixture('self-signed-cert.pem'),
        key: fixture('self-signed-key.pem'),
        ca: fixture('client-ca-cert.pem'),
        requestCert: true,
        rejectUnauthorized: true,
      },
      (req, res) => {
        const peer = (req.socket as TLSSocket).getPeerCertificate();
        res.setHeader('connection', 'close');
        res.end(`hello ${String(peer.subject?.CN ?? 'nobody')}`);
      },
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-certs-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    secrets.clear();
    certificates = new HttpCertificatesService(storage, credentials);
    client = new HttpClientService(undefined, certificates);
  });

  afterEach(() => {
    client.onModuleDestroy();
    certificates.onModuleDestroy();
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const get = (url: string) => client.send({ method: 'GET', url, headers: [], insecure: true });

  it('checks the files and stores the key material encrypted', () => {
    expect(() => certificates.create({ host: '127.0.0.1', ...pem, passphrase: 'wrong' })).toThrow('The passphrase is wrong.');
    expect(() => certificates.create({ host: '127.0.0.1', ...pem })).toThrow('enter it');
    expect(() =>
      certificates.create({ host: '127.0.0.1', kind: 'pem', cert: pem.cert, key: fixture('self-signed-key.pem').toString() }),
    ).toThrow('The key does not belong to the certificate.');
    expect(() => certificates.create({ host: 'https://x.test/path', ...pem, passphrase: 'test-pass' })).toThrow('Enter a host name');

    const created = certificates.create({ host: ' API.Example.com ', port: 8443, ...pem, certFileName: 'c.pem', keyFileName: 'k.pem', passphrase: 'test-pass' });
    expect(created).toMatchObject({
      host: 'api.example.com',
      port: 8443,
      kind: 'pem',
      certFileName: 'c.pem',
      keyFileName: 'k.pem',
      hasPassphrase: true,
      enabled: true,
      subject: 'CN=test-client',
      issuer: 'CN=Test Client CA',
    });
    expect(created.validTo).toMatch(/^2126-/);
    const row = storage.getDatabase().prepare('SELECT data FROM http_certificates').get() as { data: string };
    expect(row.data).toMatch(/^v1:/);
    expect(row.data).not.toContain('BEGIN');

    // Updating without files keeps them.
    const updated = certificates.update(created.id, { host: '*.example.com', port: null, kind: 'pem', enabled: false });
    expect(updated).toMatchObject({ host: '*.example.com', port: null, certFileName: 'c.pem', hasPassphrase: true, enabled: false });
    certificates.delete(created.id);
    expect(certificates.list()).toEqual([]);
  });

  it('presents the certificate only to its host and port', async () => {
    // TLS 1.3 servers close the connection after the handshake ("other side closed").
    await expect(get(`https://127.0.0.1:${port}/`)).rejects.toThrow('If the server requires a client certificate');

    const other = certificates.create({ host: 'localhost', ...pem, passphrase: 'test-pass' });
    await expect(get(`https://127.0.0.1:${port}/`)).rejects.toThrow();
    certificates.delete(other.id);

    const wrongPort = certificates.create({ host: '127.0.0.1', port: port + 1, ...pem, passphrase: 'test-pass' });
    await expect(get(`https://127.0.0.1:${port}/`)).rejects.toThrow();
    certificates.update(wrongPort.id, { host: '127.0.0.1', port, kind: 'pem' });

    const response = await get(`https://127.0.0.1:${port}/`);
    expect(response.body).toBe('hello test-client');
    expect(certificates.matchFor(`https://127.0.0.1:${port}/x?token=1`)?.id).toBe(wrongPort.id);
    expect(certificates.matchFor(`http://127.0.0.1:${port}/`)).toBeNull();

    // Disabled certificates are not used.
    certificates.update(wrongPort.id, { host: '127.0.0.1', port, kind: 'pem', enabled: false });
    await expect(get(`https://127.0.0.1:${port}/`)).rejects.toThrow('If the server requires a client certificate');
  });

  it('uses PFX files and prefers exact hosts over wildcards', async () => {
    const pfxBase64 = fixture('client.p12').toString('base64');
    expect(() => certificates.create({ host: '127.0.0.1', kind: 'pfx', pfxBase64, passphrase: 'nope' })).toThrow('The passphrase is wrong.');
    const pfx = certificates.create({ host: '127.0.0.1', kind: 'pfx', pfxBase64, pfxFileName: 'client.p12', passphrase: 'test-pass' });
    expect(pfx).toMatchObject({ kind: 'pfx', pfxFileName: 'client.p12', subject: 'CN=test-client' });
    expect((await get(`https://127.0.0.1:${port}/`)).body).toBe('hello test-client');

    const wildcard = certificates.create({ host: '*.example.com', ...pem, passphrase: 'test-pass' });
    const exact = certificates.create({ host: 'api.example.com', ...pem, passphrase: 'test-pass' });
    expect(certificates.matchFor('https://api.example.com/')?.id).toBe(exact.id);
    expect(certificates.matchFor('https://a.b.example.com/')?.id).toBe(wildcard.id);
    expect(certificates.matchFor('https://example.com/')).toBeNull();
  });

  describe('trusted CAs', () => {
    let plain: Server;
    let plainPort: number;

    beforeAll(async () => {
      plain = createServer({ cert: fixture('self-signed-cert.pem'), key: fixture('self-signed-key.pem') }, (_req, res) => {
        res.setHeader('connection', 'close');
        res.end('trusted');
      });
      await new Promise<void>((resolve) => plain.listen(0, '127.0.0.1', resolve));
      plainPort = (plain.address() as AddressInfo).port;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => plain.close(() => resolve()));
    });

    const strict = (url: string) => client.send({ method: 'GET', url, headers: [], insecure: false });

    it('checks the file and reads its details', () => {
      expect(() => certificates.saveCa(null, { name: 'Bad', pem: 'not a certificate' })).toThrow('could not be read');
      expect(() => certificates.saveCa(null, { name: ' ', pem: fixture('self-signed-cert.pem').toString() })).toThrow('Enter a name');

      const bundle = `${fixture('self-signed-cert.pem').toString()}\n${fixture('client-ca-cert.pem').toString()}`;
      const created = certificates.saveCa(null, { name: 'Dev CAs', pem: bundle, fileName: 'bundle.pem' });
      expect(created).toMatchObject({ name: 'Dev CAs', fileName: 'bundle.pem', count: 2, subject: 'CN=localhost', enabled: true });

      // Renaming keeps the file.
      const renamed = certificates.saveCa(created.id, { name: 'Renamed', enabled: false });
      expect(renamed).toMatchObject({ name: 'Renamed', count: 2, fileName: 'bundle.pem', enabled: false });

      const der = new X509Certificate(fixture('client-ca-cert.pem')).raw.toString('base64');
      expect(certificates.saveCa(null, { name: 'DER', derBase64: der })).toMatchObject({ count: 1, subject: 'CN=Test Client CA' });
      certificates.deleteCa(created.id);
      expect(certificates.listCa().map((ca) => ca.name)).toEqual(['DER']);
    });

    it('trusts added CAs on top of the default roots', async () => {
      await expect(strict(`https://127.0.0.1:${plainPort}/`)).rejects.toThrow('Trusted CAs');

      const ca = certificates.saveCa(null, { name: 'Local', pem: fixture('self-signed-cert.pem').toString() });
      expect((await strict(`https://127.0.0.1:${plainPort}/`)).body).toBe('trusted');

      certificates.saveCa(ca.id, { name: 'Local', enabled: false });
      await expect(strict(`https://127.0.0.1:${plainPort}/`)).rejects.toThrow('Trusted CAs');
    });
  });
});
