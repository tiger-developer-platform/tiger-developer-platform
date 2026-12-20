import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import type { HttpWebSocketConnect, HttpWebSocketEvent } from '@tiger-developer-platform/contracts';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpCertificatesService } from '../certificates/http-certificates.service';
import { HttpClientService } from '../http-client.service';
import { HttpProxyService } from '../proxy/http-proxy.service';
import { HttpWebSocketService } from './http-websocket.service';

/** One unmasked frame from the server (payloads under 64 KiB). */
function frame(opcode: number, payload: Buffer): Buffer {
  const header = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([header, payload]);
}

/** Masked frames from a client, as read so far: [opcode, payload][] and the bytes left over. */
function readFrames(buffer: Buffer): { frames: Array<[number, Buffer]>; rest: Buffer } {
  const frames: Array<[number, Buffer]> = [];
  let offset = 0;
  while (buffer.length - offset >= 6) {
    const opcode = buffer[offset] & 0x0f;
    let length = buffer[offset + 1] & 0x7f;
    let start = offset + 2;
    if (length === 126) {
      length = buffer.readUInt16BE(start);
      start += 2;
    }
    if (buffer.length < start + 4 + length) break;
    const mask = buffer.subarray(start, start + 4);
    const payload = Buffer.from(buffer.subarray(start + 4, start + 4 + length));
    for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
    frames.push([opcode, payload]);
    offset = start + 4 + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

describe('HttpWebSocketService', () => {
  let directory: string;
  let storage: StorageService;
  let certificates: HttpCertificatesService;
  let proxy: HttpProxyService;
  let client: HttpClientService;
  let websockets: HttpWebSocketService;
  let server: Server;
  let proxyServer: Server;
  let port: number;
  let proxyPort: number;
  /** Handshake requests the test server got. */
  let handshakes: IncomingMessage[];
  let tunnels: string[];
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const credentials = {
    saveSecret: () => undefined,
    getSecret: () => null,
    deleteSecret: () => undefined,
  } as unknown as CredentialService;

  beforeAll(async () => {
    // A WebSocket echo server: "/deny" answers 403; "/bye" closes after the first message.
    server = createServer((_req, res) => res.writeHead(404).end());
    server.on('upgrade', (req: IncomingMessage, socket: Socket) => {
      handshakes.push(req);
      if (req.url === '/deny') {
        socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
        return;
      }
      const accept = createHash('sha1').update(`${String(req.headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      const protocol = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0]?.trim();
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${protocol ? `Sec-WebSocket-Protocol: ${protocol}\r\n` : ''}\r\n`,
      );
      socket.write(frame(1, Buffer.from('hello')));
      let buffer: Buffer = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        const { frames, rest } = readFrames(Buffer.concat([buffer, chunk]));
        buffer = rest;
        for (const [opcode, payload] of frames) {
          if (opcode === 8) {
            socket.end(frame(8, payload));
            return;
          }
          socket.write(frame(opcode, opcode === 1 ? Buffer.from(`echo ${payload.toString()}`) : payload));
          if (req.url === '/bye') socket.end(frame(8, Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from('done')])));
        }
      });
      socket.on('error', () => undefined);
    });
    proxyServer = createServer((_req, res) => res.writeHead(405).end());
    proxyServer.on('connect', (req, socket: Socket, head) => {
      tunnels.push(String(req.url));
      const [host, target] = String(req.url).split(':');
      const upstream = connect(Number(target), host, () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
    });
    const listen = async (target: Server) => {
      await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
      return (target.address() as AddressInfo).port;
    };
    port = await listen(server);
    proxyPort = await listen(proxyServer);
  });

  afterAll(async () => {
    for (const target of [server, proxyServer]) {
      target.closeAllConnections();
      await new Promise<void>((resolve) => target.close(() => resolve()));
    }
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-ws-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    certificates = new HttpCertificatesService(storage, credentials);
    proxy = new HttpProxyService(storage, credentials, certificates);
    client = new HttpClientService(undefined, certificates, proxy);
    websockets = new HttpWebSocketService(client);
    handshakes = [];
    tunnels = [];
  });

  afterEach(() => {
    websockets.onModuleDestroy();
    client.onModuleDestroy();
    proxy.onModuleDestroy();
    certificates.onModuleDestroy();
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  /** Connects, runs `talk` once open, and returns every event until the connection closes. */
  async function session(request: Partial<HttpWebSocketConnect>, talk: (id: string) => void = () => undefined) {
    const events: HttpWebSocketEvent[] = [];
    const stop = new AbortController();
    await websockets.connect(
      { url: `ws://127.0.0.1:${port}/`, headers: [], ...request },
      (event) => {
        events.push(event);
        if (event.type === 'open') talk(event.id);
      },
      stop.signal,
    );
    return events.map((event) => {
      const { at: _at, ...rest } = event;
      return rest.type === 'open' ? { ...rest, id: 'id' } : rest;
    });
  }

  it('sends and receives text and binary messages with headers and a subprotocol', async () => {
    const events = await session({ headers: [{ name: 'X-Token', value: 'abc' }], protocols: ['chat', 'json'] }, (id) => {
      // After the server's greeting has arrived.
      setTimeout(() => {
        websockets.send(id, { data: 'hi' });
        websockets.send(id, { data: Buffer.from([1, 2, 3]).toString('base64'), binary: true });
      }, 50);
      setTimeout(() => websockets.close(id, 1000, 'bye'), 150);
    });
    expect(handshakes[0].headers['x-token']).toBe('abc');
    expect(events).toEqual([
      { type: 'open', id: 'id', protocol: 'chat' },
      { type: 'message', direction: 'in', data: 'hello', binary: false, size: 5 },
      { type: 'message', direction: 'out', data: 'hi', binary: false, size: 2 },
      { type: 'message', direction: 'out', data: 'AQID', binary: true, size: 3 },
      { type: 'message', direction: 'in', data: 'echo hi', binary: false, size: 7 },
      { type: 'message', direction: 'in', data: 'AQID', binary: true, size: 3 },
      { type: 'close', code: 1000, reason: 'bye' },
    ]);
  });

  it('reports a close by the server and a refused handshake', async () => {
    const closed = await session({ url: `ws://127.0.0.1:${port}/bye` }, (id) => websockets.send(id, { data: 'x' }));
    expect(closed.at(-1)).toEqual({ type: 'close', code: 1000, reason: 'done' });

    const refused = await session({ url: `ws://127.0.0.1:${port}/deny` });
    expect(refused[0]).toEqual({ type: 'error', message: expect.stringContaining('did not accept the WebSocket connection') as string });
    expect(refused.at(-1)).toMatchObject({ type: 'close', code: 1006 });

    const unreachable = await session({ url: 'ws://127.0.0.1:1/' });
    expect(unreachable[0]).toMatchObject({ type: 'error' });
    expect(() => websockets.send('00000000-0000-0000-0000-000000000000', { data: 'x' })).toThrow('closed');
  });

  it('connects through the proxy with a tunnel', async () => {
    proxy.save({ enabled: true, url: `http://127.0.0.1:${proxyPort}`, username: '', bypass: [] });
    const events = await session({}, (id) => websockets.close(id));
    expect(tunnels).toEqual([`127.0.0.1:${port}`]);
    expect(events[0]).toMatchObject({ type: 'open' });
  });

  it('closes when the app goes away', async () => {
    const stop = new AbortController();
    const events: HttpWebSocketEvent[] = [];
    await websockets.connect({ url: `ws://127.0.0.1:${port}/`, headers: [] }, (event) => {
      events.push(event);
      if (event.type === 'open') stop.abort();
    }, stop.signal);
    expect(events.at(-1)).toMatchObject({ type: 'close', code: 1000 });
  });
});
