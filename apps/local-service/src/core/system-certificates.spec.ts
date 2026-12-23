import { X509Certificate } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import * as tls from 'node:tls';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'modules', 'http', 'fixtures', name), 'utf8');

/** Node drops duplicates, so CAs are compared by fingerprint. */
const fingerprints = (pems: readonly string[]) => new Set(pems.map((pem) => new X509Certificate(pem).fingerprint256));

/** A fresh copy of the module, as it reads the system's CAs only once. */
const load = () => {
  jest.resetModules();
  return jest.requireActual<typeof import('./system-certificates')>('./system-certificates');
};

describe('system certificates', () => {
  const realTls = jest.requireActual<typeof import('node:tls')>('node:tls');
  const original = tls.getCACertificates('default');
  let server: Server;
  let url: string;

  const systemHas = (read: () => string[]) => {
    const real = realTls.getCACertificates;
    jest.spyOn(realTls, 'getCACertificates').mockImplementation((type) => (type === 'system' ? read() : real(type)));
  };

  beforeAll(async () => {
    server = createServer({ cert: fixture('self-signed-cert.pem'), key: fixture('self-signed-key.pem') }, (_req, res) => {
      res.setHeader('connection', 'close');
      res.end('trusted');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    realTls.setDefaultCACertificates(original);
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("trusts the system's CAs for plain connections, on top of the default ones", async () => {
    await expect(fetch(url)).rejects.toThrow('fetch failed');
    systemHas(() => [fixture('self-signed-cert.pem')]);
    load().trustSystemRoots();
    expect(await (await fetch(url)).text()).toBe('trusted');
    const expected = fingerprints([...original, fixture('self-signed-cert.pem')]);
    expect(fingerprints(realTls.getCACertificates('default'))).toEqual(expected);
    expect(expected.size).toBe(fingerprints(original).size + 1);
  });

  it('keeps the default CAs when the system store cannot be read', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    systemHas(() => {
      throw new Error('no store');
    });
    const { systemRoots, trustSystemRoots } = load();
    trustSystemRoots();
    expect(systemRoots()).toEqual([]);
    expect(fingerprints(realTls.getCACertificates('default'))).toEqual(fingerprints(original));
  });
});
