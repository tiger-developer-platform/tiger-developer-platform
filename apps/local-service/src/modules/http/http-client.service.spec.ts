import * as fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { createServer, type Server } from 'node:http';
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
            }),
          );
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
    } finally {
      https.closeAllConnections();
      await new Promise((resolve) => https.close(resolve));
      client.onModuleDestroy();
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
