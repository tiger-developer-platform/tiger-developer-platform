import * as fs from 'node:fs';
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import { connect, type AddressInfo, type Socket } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TLSSocket } from 'node:tls';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpCertificatesService } from '../certificates/http-certificates.service';
import { HttpClientService } from '../http-client.service';
import { bypasses, DEFAULT_BYPASS, HttpProxyService } from './http-proxy.service';

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, '..', 'fixtures', name));

describe('HttpProxyService', () => {
  let directory: string;
  let storage: StorageService;
  let certificates: HttpCertificatesService;
  let proxy: HttpProxyService;
  let client: HttpClientService;
  let proxyServer: HttpServer;
  let plainServer: HttpServer;
  let tlsServer: HttpsServer;
  let proxyPort: number;
  let plainPort: number;
  let tlsPort: number;
  /** What the test proxy did: "CONNECT host:port" or "GET http://…", with the Proxy-Authorization it got. */
  let seen: Array<{ line: string; auth: string | null }>;
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;

  /** Basic credentials the test proxy asks for when set. */
  let required: string | null = null;

  beforeAll(async () => {
    // A forward proxy: tunnels CONNECT, forwards absolute-form requests.
    proxyServer = createHttpServer((req, res) => {
      seen.push({ line: `${req.method} ${req.url}`, auth: req.headers['proxy-authorization'] ?? null });
      if (required && req.headers['proxy-authorization'] !== required) {
        res.writeHead(407, { 'proxy-authenticate': 'Basic realm="test"' });
        res.end();
        return;
      }
      const target = new URL(req.url ?? '/');
      const forwarded = httpRequest(
        { host: target.hostname, port: target.port, path: target.pathname + target.search, method: req.method, headers: { ...req.headers, 'x-via-proxy': '1' } },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        },
      );
      req.pipe(forwarded);
    });
    proxyServer.on('connect', (req, socket: Socket, head) => {
      seen.push({ line: `CONNECT ${req.url}`, auth: req.headers['proxy-authorization'] ?? null });
      if (required && req.headers['proxy-authorization'] !== required) {
        socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n');
        return;
      }
      const [host, port] = (req.url ?? '').split(':');
      const upstream = connect(Number(port), host, () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });
    plainServer = createHttpServer((req, res) => {
      res.setHeader('connection', 'close');
      res.end(`plain ${req.headers['x-via-proxy'] ? 'via proxy' : 'direct'}`);
    });
    // Asks for a client certificate signed by the test CA (optional, so its absence can be reported).
    tlsServer = createHttpsServer(
      { cert: fixture('self-signed-cert.pem'), key: fixture('self-signed-key.pem'), ca: fixture('client-ca-cert.pem'), requestCert: true, rejectUnauthorized: false },
      (req, res) => {
        const peer = (req.socket as TLSSocket).getPeerCertificate();
        res.setHeader('connection', 'close');
        res.end(`tls ${String(peer.subject?.CN ?? 'nobody')}`);
      },
    );
    const listen = async (server: HttpServer | HttpsServer) => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      return (server.address() as AddressInfo).port;
    };
    proxyPort = await listen(proxyServer);
    plainPort = await listen(plainServer);
    tlsPort = await listen(tlsServer);
  });

  afterAll(async () => {
    for (const server of [proxyServer, plainServer, tlsServer]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-proxy-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    secrets.clear();
    certificates = new HttpCertificatesService(storage, credentials);
    proxy = new HttpProxyService(storage, credentials, certificates);
    client = new HttpClientService(undefined, certificates, proxy);
    seen = [];
    required = null;
  });

  afterEach(() => {
    client.onModuleDestroy();
    proxy.onModuleDestroy();
    certificates.onModuleDestroy();
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const useProxy = (extra: { username?: string; password?: string; bypass?: string[] } = {}) =>
    proxy.save({ enabled: true, url: `http://127.0.0.1:${proxyPort}`, username: extra.username ?? '', password: extra.password, bypass: extra.bypass ?? [] });
  const body = async (url: string, insecure = false) => (await client.send({ method: 'GET', url, headers: [], insecure })).body;

  it('matches bypass entries', () => {
    expect(bypasses('localhost', DEFAULT_BYPASS)).toBe(true);
    expect(bypasses('[::1]', DEFAULT_BYPASS)).toBe(true);
    expect(bypasses('api.corp.example', ['*.corp.example'])).toBe(true);
    expect(bypasses('corp.example', ['.corp.example'])).toBe(true);
    expect(bypasses('notcorp.example', ['*.corp.example'])).toBe(false);
    expect(bypasses('anything', ['*'])).toBe(true);
  });

  it('keeps the settings, with the password encrypted', () => {
    expect(proxy.get()).toEqual({ enabled: false, url: '', username: '', hasPassword: false, bypass: DEFAULT_BYPASS });
    expect(() => proxy.save({ enabled: true, url: 'socks5://127.0.0.1:1080', username: '', bypass: [] })).toThrow('SOCKS');
    expect(() => proxy.save({ enabled: true, url: 'http://u:p@proxy:3128', username: '', bypass: [] })).toThrow('own fields');
    expect(() => proxy.save({ enabled: true, url: 'http://proxy:3128', username: '', bypass: ['http://x'] })).toThrow('not a host name');

    const saved = useProxy({ username: 'ada', password: 'pr0xy-pass', bypass: ['LOCALHOST', ' ', 'localhost'] });
    expect(saved).toMatchObject({ enabled: true, username: 'ada', hasPassword: true, bypass: ['localhost'] });
    const stored = fs.readFileSync(path.join(directory, fs.readdirSync(directory).find((name) => name.endsWith('.sqlite'))!));
    expect(stored.includes('pr0xy-pass')).toBe(false);
    // Left out: kept; empty: removed.
    expect(proxy.save({ ...saved, password: undefined }).hasPassword).toBe(true);
    expect(proxy.save({ ...saved, password: '' }).hasPassword).toBe(false);
  });

  it('sends http requests as proxy requests and https through a tunnel', async () => {
    useProxy({ username: 'ada', password: 'secret' });
    required = `Basic ${Buffer.from('ada:secret').toString('base64')}`;
    await expect(body(`http://127.0.0.1:${plainPort}/a`)).resolves.toBe('plain via proxy');
    await expect(body(`https://127.0.0.1:${tlsPort}/b`, true)).resolves.toBe('tls nobody');
    expect(seen.map((entry) => entry.line)).toEqual([`GET http://127.0.0.1:${plainPort}/a`, `CONNECT 127.0.0.1:${tlsPort}`]);
    expect(seen.every((entry) => entry.auth === required)).toBe(true);
  });

  it('presents client certificates and checks certificates through the tunnel', async () => {
    useProxy();
    certificates.create({ host: '127.0.0.1', kind: 'pem', cert: fixture('client-cert.pem').toString(), key: fixture('client-key.pem').toString(), passphrase: 'test-pass' });
    await expect(body(`https://127.0.0.1:${tlsPort}/`, true)).resolves.toBe('tls test-client');
    // Certificate checks still apply inside the tunnel.
    await expect(body(`https://127.0.0.1:${tlsPort}/`)).rejects.toThrow('Trusted CAs');
    certificates.saveCa(null, { name: 'Test server', pem: fixture('self-signed-cert.pem').toString() });
    await expect(body(`https://localhost:${tlsPort}/`)).resolves.toBe('tls nobody');
    expect(seen.filter((entry) => entry.line.startsWith('CONNECT')).length).toBe(3);
  });

  it('reaches bypassed hosts directly and reports proxy errors', async () => {
    useProxy({ bypass: ['127.0.0.1'] });
    await expect(body(`http://127.0.0.1:${plainPort}/`)).resolves.toBe('plain direct');
    expect(seen).toEqual([]);

    useProxy({ username: 'ada', password: 'wrong' });
    required = 'Basic nope';
    await expect(body(`https://127.0.0.1:${tlsPort}/`, true)).rejects.toThrow('needs a sign-in, or the user name or password is wrong (407)');
    await expect(body(`http://127.0.0.1:${plainPort}/`)).rejects.toThrow('needs a sign-in, or the user name or password is wrong (407)');

    proxy.save({ enabled: true, url: 'http://127.0.0.1:1', username: '', bypass: [] });
    await expect(body(`https://127.0.0.1:${tlsPort}/`, true)).rejects.toThrow('The proxy 127.0.0.1:1 could not be reached');
    await expect(body(`http://127.0.0.1:${plainPort}/`)).rejects.toThrow('sent through the proxy http://127.0.0.1:1');

    proxy.save({ enabled: false, url: 'http://127.0.0.1:1', username: '', bypass: [] });
    await expect(body(`http://127.0.0.1:${plainPort}/`)).resolves.toBe('plain direct');
  });
});
