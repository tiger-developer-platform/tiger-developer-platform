import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
import { createSecureServer } from 'node:http2';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

import type { Response } from 'express';

import type { SendHttpRequestDto } from './dto/send-request.dto';
import { HttpClientService, isTextual, MAX_RESPONSE_BYTES } from './http-client.service';
import { HttpController } from './http.controller';

describe('HttpClientService', () => {
  let server: Server;
  let base: string;
  let hanging = 0;
  let hangClosed = 0;
  const client = new HttpClientService();

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        if (url.pathname === '/echo') {
          response.setHeader('content-type', 'application/json');
          response.setHeader('set-cookie', ['a=1', 'b=2']);
          response.end(
            JSON.stringify({
              method: request.method,
              query: url.search,
              header: request.headers['x-test'] ?? null,
              contentType: request.headers['content-type'] ?? null,
              body: Buffer.concat(chunks).toString('utf8'),
              ...(request.headers.authorization ? { authorization: request.headers.authorization } : {}),
            }),
          );
        } else if (url.pathname === '/raw') {
          response.end(request.url);
        } else if (url.pathname.startsWith('/chain/')) {
          const left = Number(url.pathname.slice('/chain/'.length));
          response.writeHead(302, { location: left > 1 ? `/chain/${left - 1}` : '/echo' }).end();
        } else if (url.pathname.startsWith('/status/')) {
          response.writeHead(Number(url.pathname.slice('/status/'.length)), { location: '/echo' }).end();
        } else if (url.pathname === '/elsewhere') {
          // Same server, another origin (localhost instead of 127.0.0.1).
          response.writeHead(302, { location: `http://localhost:${(server.address() as AddressInfo).port}/echo` }).end();
        } else if (url.pathname === '/redirect') {
          response.writeHead(302, { location: '/echo' }).end();
        } else if (url.pathname === '/binary') {
          response.setHeader('content-type', 'image/png');
          response.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        } else if (url.pathname === '/big') {
          response.setHeader('content-type', 'text/plain');
          response.end('x'.repeat(MAX_RESPONSE_BYTES + 10));
        } else if (url.pathname === '/slow') {
          setTimeout(() => response.end('late'), 3_000);
        } else if (url.pathname === '/hang') {
          // Never answers; records when the caller gives up.
          hanging += 1;
          request.socket.on('close', () => {
            hangClosed += 1;
          });
        } else if (url.pathname === '/drip') {
          response.writeHead(200, { 'content-type': 'text/plain' });
          response.write('first chunk');
          request.socket.on('close', () => {
            hangClosed += 1;
          });
        } else {
          response.writeHead(404, { 'content-type': 'text/plain' }).end('missing');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('sends method, headers and body and returns the response', async () => {
    const response = await client.send({
      method: 'POST',
      url: `${base}/echo?x=1`,
      headers: [
        { name: 'X-Test', value: 'yes' },
        { name: 'Connection', value: 'close' },
      ],
      body: '{"a":1}',
    });
    expect(response.status).toBe(200);
    expect(response.bodyEncoding).toBe('text');
    expect(JSON.parse(response.body)).toEqual({
      method: 'POST',
      query: '?x=1',
      header: 'yes',
      contentType: 'text/plain;charset=UTF-8',
      body: '{"a":1}',
    });
    expect(response.headers.filter((header) => header.name === 'set-cookie').map((header) => header.value)).toEqual([
      'a=1',
      'b=2',
    ]);
    expect(response.totalMs).toBeGreaterThanOrEqual(response.headersMs);
  });

  it('follows redirects unless told not to', async () => {
    const followed = await client.send({ method: 'GET', url: `${base}/redirect`, headers: [] });
    expect(followed.status).toBe(200);
    expect(followed.url).toBe(`${base}/echo`);

    const kept = await client.send({ method: 'GET', url: `${base}/redirect`, headers: [], followRedirects: false });
    expect(kept.status).toBe(302);
    expect(kept.headers).toContainEqual({ name: 'location', value: '/echo' });
  });

  it('stops after the most redirects allowed and counts them', async () => {
    const followed = await client.send({ method: 'GET', url: `${base}/chain/3`, headers: [], maxRedirects: 3 });
    expect(followed.status).toBe(200);
    expect(followed.redirects).toBe(3);
    await expect(client.send({ method: 'GET', url: `${base}/chain/3`, headers: [], maxRedirects: 2 })).rejects.toThrow(
      'Stopped after 2 redirects',
    );
    const defaulted = await client.send({ method: 'GET', url: `${base}/chain/9`, headers: [] });
    expect(defaulted.redirects).toBe(9);
    await expect(client.send({ method: 'GET', url: `${base}/chain/11`, headers: [] })).rejects.toThrow('Stopped after 10 redirects');
  });

  it('switches to GET on 301, 302 and 303 unless the original method is kept, and keeps it on 307 and 308', async () => {
    const post = (status: number, followOriginalMethod = false) =>
      client
        .send({
          method: 'POST',
          url: `${base}/status/${status}`,
          headers: [{ name: 'Content-Type', value: 'application/json' }],
          body: '{"a":1}',
          followOriginalMethod,
        })
        .then((response) => JSON.parse(response.body) as { method: string; body: string; contentType: string | null });
    for (const status of [301, 302, 303]) {
      expect(await post(status)).toMatchObject({ method: 'GET', body: '', contentType: null });
      expect(await post(status, true)).toMatchObject({ method: 'POST', body: '{"a":1}', contentType: 'application/json' });
    }
    for (const status of [307, 308]) expect(await post(status)).toMatchObject({ method: 'POST', body: '{"a":1}' });
  });

  it('drops the Authorization header on a redirect to another origin unless asked to keep it', async () => {
    const headers = [{ name: 'Authorization', value: 'Bearer secret' }];
    const same = await client.send({ method: 'GET', url: `${base}/redirect`, headers });
    expect(JSON.parse(same.body)).toMatchObject({ authorization: 'Bearer secret' });
    const other = await client.send({ method: 'GET', url: `${base}/elsewhere`, headers });
    expect(other.url).toMatch(/^http:\/\/localhost:/);
    expect(JSON.parse(other.body)).not.toHaveProperty('authorization');
    const kept = await client.send({ method: 'GET', url: `${base}/elsewhere`, headers, followAuthorizationHeader: true });
    expect(JSON.parse(kept.body)).toMatchObject({ authorization: 'Bearer secret' });
  });

  it('percent-encodes characters servers reject only when asked to', async () => {
    const url = `${base}/raw?q={a}|b^c`;
    expect((await client.send({ method: 'GET', url, headers: [] })).body).toBe('/raw?q={a}|b^c');
    expect((await client.send({ method: 'GET', url, headers: [], encodeUrl: true })).body).toBe('/raw?q=%7Ba%7D%7Cb%5Ec');
  });

  it('returns binary bodies as base64 and error statuses as responses', async () => {
    const binary = await client.send({ method: 'GET', url: `${base}/binary`, headers: [] });
    expect(binary.bodyEncoding).toBe('base64');
    expect(Buffer.from(binary.body, 'base64')).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const missing = await client.send({ method: 'GET', url: `${base}/nothing`, headers: [] });
    expect(missing.status).toBe(404);
    expect(missing.body).toBe('missing');
  });

  it('cuts off large bodies but reports their size', async () => {
    const response = await client.send({ method: 'GET', url: `${base}/big`, headers: [] });
    expect(response.truncated).toBe(true);
    expect(response.size).toBe(MAX_RESPONSE_BYTES + 10);
    expect(response.body.length).toBe(MAX_RESPONSE_BYTES);
  });

  it('rejects bad input and reports network failures and timeouts', async () => {
    await expect(client.send({ method: 'GET', url: 'not a url', headers: [] })).rejects.toThrow('Not a valid URL');
    await expect(client.send({ method: 'GET', url: 'file:///etc/passwd', headers: [] })).rejects.toThrow(
      'Only http',
    );
    await expect(client.send({ method: 'HEAD', url: `${base}/echo`, headers: [], body: 'x' })).rejects.toThrow(
      'HEAD requests cannot have a body',
    );
    // A port that was free a moment ago: nothing accepts the connection.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));
    await expect(client.send({ method: 'GET', url: `http://127.0.0.1:${port}/`, headers: [] })).rejects.toThrow(
      'ECONNREFUSED',
    );
    await expect(client.send({ method: 'GET', url: `${base}/slow`, headers: [], timeoutMs: 1_000 })).rejects.toThrow(
      'No response within 1 s',
    );
  });

  it('treats text, JSON and XML as text', () => {
    expect(isTextual('application/json; charset=utf-8')).toBe(true);
    expect(isTextual('application/problem+json')).toBe(true);
    expect(isTextual('text/html')).toBe(true);
    expect(isTextual('application/xml')).toBe(true);
    expect(isTextual('application/octet-stream')).toBe(false);
    expect(isTextual(null)).toBe(true);
  });

  it('sends multipart bodies with text fields and files', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-upload-'));
    const filePath = path.join(directory, 'note.txt');
    fs.writeFileSync(filePath, 'from disk');
    try {
      const response = await client.send({
        method: 'POST',
        url: `${base}/echo`,
        headers: [{ name: 'Content-Type', value: 'multipart/form-data' }],
        multipart: [
          { name: 'title', value: 'Hello' },
          { name: 'a', file: { fileName: 'note.txt', contentType: 'text/plain', path: filePath } },
          { name: 'b', file: { fileName: 'data.bin', contentBase64: Buffer.from('inline').toString('base64') } },
        ],
      });
      const echoed = JSON.parse(response.body) as { contentType: string; body: string };
      const boundary = /boundary=(.+)$/.exec(echoed.contentType)?.[1];
      expect(boundary).toBeTruthy();
      expect(echoed.body).toContain('name="title"\r\n\r\nHello');
      expect(echoed.body).toContain('name="a"; filename="note.txt"\r\nContent-Type: text/plain\r\n\r\nfrom disk');
      expect(echoed.body).toContain('name="b"; filename="data.bin"\r\nContent-Type: application/octet-stream\r\n\r\ninline');

      await expect(
        client.send({ method: 'POST', url: `${base}/echo`, headers: [], multipart: [{ name: 'x', file: { fileName: 'gone.txt', path: path.join(directory, 'gone.txt') } }] }),
      ).rejects.toThrow('was not found');
      // GET multipart bodies go through undici's request, with the boundary set.
      const getForm = JSON.parse(
        (await client.send({ method: 'GET', url: `${base}/echo`, headers: [], multipart: [{ name: 'x', value: '1' }] })).body,
      ) as { method: string; contentType: string; body: string };
      expect(getForm.method).toBe('GET');
      expect(getForm.contentType).toMatch(/^multipart\/form-data; boundary=/);
      expect(getForm.body).toContain('name="x"\r\n\r\n1');
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('accepts self-signed certificates only when asked to', async () => {
    const fixtures = path.join(__dirname, 'fixtures');
    const https: HttpsServer = createHttpsServer(
      { key: fs.readFileSync(path.join(fixtures, 'self-signed-key.pem')), cert: fs.readFileSync(path.join(fixtures, 'self-signed-cert.pem')) },
      (_request, response) => response.end('secure'),
    );
    await new Promise<void>((resolve) => https.listen(0, '127.0.0.1', resolve));
    const url = `https://127.0.0.1:${(https.address() as AddressInfo).port}/`;
    try {
      await expect(client.send({ method: 'GET', url, headers: [] })).rejects.toThrow('Accept any certificate');
      const response = await client.send({ method: 'GET', url, headers: [], insecure: true });
      expect(response.body).toBe('secure');
      // TLS versions: the server offers 1.2 and 1.3.
      const tls12 = await client.send({ method: 'GET', url, headers: [], insecure: true, tlsDisabledProtocols: ['TLSv1.3'] });
      expect(tls12.body).toBe('secure');
      await expect(
        client.send({ method: 'GET', url, headers: [], insecure: true, tlsDisabledProtocols: ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'] }),
      ).rejects.toThrow('Every TLS version is turned off');
      await expect(
        client.send({ method: 'GET', url, headers: [], insecure: true, tlsDisabledProtocols: ['TLSv1.2', 'TLSv1.3'], timeoutMs: 5_000 }),
      ).rejects.toThrow();
      // Cipher suites (TLS 1.2 ones apply when 1.3 is off).
      const cipher = await client.send({
        method: 'GET',
        url,
        headers: [],
        insecure: true,
        tlsDisabledProtocols: ['TLSv1.3'],
        ciphers: ['ECDHE-RSA-AES128-GCM-SHA256', 'ECDHE-ECDSA-AES128-GCM-SHA256'],
      });
      expect(cipher.body).toBe('secure');
    } finally {
      https.closeAllConnections();
      await new Promise((resolve) => https.close(resolve));
      client.onModuleDestroy();
    }
  });

  it('uses HTTP/2 only when asked to and the server has it', async () => {
    const fixtures = path.join(__dirname, 'fixtures');
    const h2 = createSecureServer(
      {
        key: fs.readFileSync(path.join(fixtures, 'self-signed-key.pem')),
        cert: fs.readFileSync(path.join(fixtures, 'self-signed-cert.pem')),
        allowHTTP1: true,
      },
      (request, response) => response.end(request.httpVersion),
    );
    await new Promise<void>((resolve) => h2.listen(0, '127.0.0.1', resolve));
    const url = `https://127.0.0.1:${(h2.address() as AddressInfo).port}/`;
    try {
      expect((await client.send({ method: 'GET', url, headers: [], insecure: true })).body).toBe('1.1');
      expect((await client.send({ method: 'GET', url, headers: [], insecure: true, http2: true })).body).toBe('2.0');
    } finally {
      client.onModuleDestroy();
      await new Promise((resolve) => h2.close(resolve));
    }
  });

  it('sends GET requests with a body, following redirects unless told not to', async () => {
    const query = '{"query":{"match_all":{}}}';
    const sent = await client.send({
      method: 'GET',
      url: `${base}/echo?pretty`,
      headers: [{ name: 'Content-Type', value: 'application/json' }, { name: 'X-Test', value: 'yes' }],
      body: query,
    });
    expect(sent.status).toBe(200);
    expect(sent.statusText).toBe('OK');
    expect(sent.headers.filter((header) => header.name === 'set-cookie').map((header) => header.value)).toEqual(['a=1', 'b=2']);
    expect(JSON.parse(sent.body)).toEqual({ method: 'GET', query: '?pretty', header: 'yes', contentType: 'application/json', body: query });

    const followed = await client.send({ method: 'GET', url: `${base}/redirect`, headers: [], body: query });
    expect(followed.url).toBe(`${base}/echo`);
    expect(JSON.parse(followed.body)).toMatchObject({ method: 'GET', body: query });

    const manual = await client.send({ method: 'GET', url: `${base}/redirect`, headers: [], body: query, followRedirects: false });
    expect(manual.status).toBe(302);

    const cancel = new AbortController();
    const before = hangClosed;
    const sending = client.send({ method: 'GET', url: `${base}/hang`, headers: [], body: query, timeoutMs: 60_000 }, cancel.signal);
    setTimeout(() => cancel.abort(), 100);
    await expect(sending).rejects.toMatchObject({ status: 499 });
    for (let tries = 0; tries < 100 && hangClosed === before; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hangClosed).toBeGreaterThan(before);

    await expect(
      client.send({ method: 'GET', url: `${base}/slow`, headers: [], body: query, timeoutMs: 200 }),
    ).rejects.toThrow('No response within');
  });

  describe('cancelling', () => {
    const waitFor = async (check: () => boolean) => {
      for (let tries = 0; tries < 100 && !check(); tries += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      return check();
    };

    it('aborts the outgoing request while waiting for the answer', async () => {
      const cancel = new AbortController();
      const before = hangClosed;
      const started = hanging;
      const sending = client.send({ method: 'GET', url: `${base}/hang`, headers: [], timeoutMs: 60_000 }, cancel.signal);
      await waitFor(() => hanging > started);
      cancel.abort();
      await expect(sending).rejects.toMatchObject({ status: 499, message: 'The request was cancelled.' });
      expect(await waitFor(() => hangClosed > before)).toBe(true);
    });

    it('aborts while the body is read', async () => {
      const cancel = new AbortController();
      const before = hangClosed;
      const sending = client.send({ method: 'GET', url: `${base}/drip`, headers: [], timeoutMs: 60_000 }, cancel.signal);
      setTimeout(() => cancel.abort(), 150);
      await expect(sending).rejects.toMatchObject({ status: 499 });
      expect(await waitFor(() => hangClosed > before)).toBe(true);
    });

    it('does not send at all when already cancelled', async () => {
      const cancel = new AbortController();
      cancel.abort();
      const before = hanging;
      await expect(client.send({ method: 'GET', url: `${base}/hang`, headers: [] }, cancel.signal)).rejects.toMatchObject({ status: 499 });
      expect(hanging).toBe(before);
    });

    it('is cancelled by the controller when the caller disconnects', async () => {
      const response = new EventEmitter() as EventEmitter & { writableFinished: boolean };
      response.writableFinished = false;
      const controller = new HttpController(client);
      const before = hangClosed;
      const started = hanging;
      const sending = controller.send(
        { method: 'GET', url: `${base}/hang`, headers: [], timeoutMs: 60_000 } as SendHttpRequestDto,
        response as unknown as Response,
      );
      await waitFor(() => hanging > started);
      response.emit('close');
      await expect(sending).rejects.toMatchObject({ status: 499 });
      expect(await waitFor(() => hangClosed > before)).toBe(true);
      expect(response.listenerCount('close')).toBe(0);
    });
  });
});
