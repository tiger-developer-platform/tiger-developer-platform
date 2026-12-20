import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { HttpOAuthConfig } from '@tiger-developer-platform/contracts';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpClientService } from '../http-client.service';
import { OAuthService } from './oauth.service';

/** A free local port (for the redirect address). */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe('OAuthService', () => {
  let directory: string;
  let storage: StorageService;
  let oauth: OAuthService;
  let server: Server;
  let base: string;
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;

  /** Token requests the fake server received. */
  let received: Array<{ authorization: string | null; params: Record<string, string> }>;
  let issued: number;
  /** PKCE challenge sent to the authorization endpoint. */
  let challenge: string | null;
  /** Device code: "authorization_pending" answers left before the token (or the error) comes. */
  let pending: number;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://x');
        res.setHeader('connection', 'close');
        if (url.pathname === '/echo') {
          res.end(req.headers.authorization ?? 'none');
          return;
        }
        const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));
        received.push({ authorization: req.headers.authorization ?? null, params });
        res.setHeader('content-type', 'application/json');
        if (url.pathname === '/device') {
          // ?code= picks the device code, and with it how the polls end.
          const code = url.searchParams.get('code') ?? 'dev-ok';
          res.end(
            code === 'broken'
              ? JSON.stringify({ user_code: 'ABCD-EFGH' })
              : JSON.stringify({
                  device_code: code,
                  user_code: 'ABCD-EFGH',
                  verification_uri: 'https://id.example.com/device',
                  verification_uri_complete: 'https://id.example.com/device?user_code=ABCD-EFGH',
                  expires_in: 600,
                  interval: 0.02,
                }),
          );
          return;
        }
        if (params.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
          if (pending > 0) {
            pending -= 1;
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'authorization_pending' }));
            return;
          }
          if (params.device_code !== 'dev-ok') {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: params.device_code === 'dev-denied' ? 'access_denied' : 'expired_token' }));
            return;
          }
        }
        if (params.grant_type === 'password' && params.password !== 'right') {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Wrong password' }));
          return;
        }
        if (params.grant_type === 'authorization_code') {
          const expected = createHash('sha256').update(params.code_verifier ?? '').digest('base64url');
          if (params.code !== 'the-code' || expected !== challenge) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
        }
        issued += 1;
        res.end(
          JSON.stringify({
            access_token: `access-${issued}`,
            token_type: 'Bearer',
            expires_in: url.searchParams.get('expires') ? Number(url.searchParams.get('expires')) : 3600,
            ...(params.grant_type === 'refresh_token' ? {} : { refresh_token: `refresh-${issued}` }),
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-oauth-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    secrets.clear();
    oauth = new OAuthService(storage, credentials);
    received = [];
    issued = 0;
    challenge = null;
    pending = 0;
  });

  afterEach(() => {
    oauth.onModuleDestroy();
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const clientCredentials = (extra: Partial<HttpOAuthConfig> = {}): HttpOAuthConfig => ({
    grantType: 'client_credentials',
    tokenUrl: `${base}/token`,
    clientId: 'app',
    clientSecret: 's3cret',
    scope: 'read',
    ...extra,
  });

  it('gets client credentials tokens and keeps them encrypted per owner and settings', async () => {
    const request = { owner: 'node-1', config: clientCredentials() };
    expect(oauth.status(request).hasToken).toBe(false);

    const status = await oauth.fetchToken(request);
    expect(status).toMatchObject({ hasToken: true, canRefresh: true, scope: 'read', preview: 'access…' });
    expect(status.expiresAt).toBeGreaterThan(Date.now());
    expect(received[0]).toEqual({
      authorization: `Basic ${Buffer.from('app:s3cret').toString('base64')}`,
      params: { grant_type: 'client_credentials', scope: 'read' },
    });
    expect(await oauth.accessToken(request)).toBe('access-1');

    const stored = storage.getDatabase().prepare('SELECT data FROM http_oauth_tokens WHERE owner = ?').get('node-1') as {
      data: string;
    };
    expect(stored.data).toMatch(/^v1:/);
    expect(stored.data).not.toContain('access-1');

    // Other settings do not use the token; an unsaved tab's token stays in memory.
    expect(oauth.status({ owner: 'node-1', config: clientCredentials({ scope: 'write' }) }).hasToken).toBe(false);
    await oauth.fetchToken({ owner: 'tab-9', config: clientCredentials({ clientAuth: 'body' }) });
    expect(received[1].params).toMatchObject({ client_id: 'app', client_secret: 's3cret' });
    expect(received[1].authorization).toBeNull();
    expect(storage.getDatabase().prepare("SELECT COUNT(*) AS n FROM http_oauth_tokens WHERE owner = 'tab-9'").get()).toEqual({ n: 0 });

    oauth.move('tab-9', 'node-2');
    expect(oauth.status({ owner: 'node-2', config: clientCredentials({ clientAuth: 'body' }) }).hasToken).toBe(true);
    oauth.clear('node-1');
    expect(oauth.status(request).hasToken).toBe(false);
  });

  it('refreshes expiring tokens and fetches new ones when it can', async () => {
    const request = { owner: 'col-1', config: clientCredentials({ tokenUrl: `${base}/token?expires=10` }) };
    await oauth.fetchToken(request);
    // Expires within the safety margin: refreshed (the refresh token is kept).
    expect(await oauth.accessToken(request)).toBe('access-2');
    expect(received[1].params).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-1' });
    expect(oauth.status(request).canRefresh).toBe(true);

    // Without any token, client credentials are fetched when the request is sent.
    expect(await oauth.accessToken({ owner: 'col-2', config: clientCredentials() })).toBe('access-3');
  });

  it('reports token endpoint errors and asks for a sign-in for the authorization code', async () => {
    const password = { owner: 'node-1', config: clientCredentials({ grantType: 'password', username: 'ada', password: 'wrong' }) };
    await expect(oauth.fetchToken(password)).rejects.toThrow('The token endpoint answered 400: Wrong password (invalid_grant).');
    password.config.password = 'right';
    await oauth.fetchToken(password);
    expect(received[1].params).toMatchObject({ grant_type: 'password', username: 'ada', password: 'right' });

    const code = { owner: 'node-2', config: clientCredentials({ grantType: 'authorization_code', authUrl: `${base}/authorize` }) };
    await expect(oauth.accessToken(code)).rejects.toThrow('Get new access token');
    await expect(oauth.fetchToken({ owner: 'node-1', config: clientCredentials({ tokenUrl: 'http://127.0.0.1:1/token' }) })).rejects.toThrow(
      'The token endpoint could not be reached',
    );
  });

  it('signs in with the authorization code and PKCE through the loopback redirect', async () => {
    const port = await freePort();
    const config = clientCredentials({
      grantType: 'authorization_code',
      authUrl: `${base}/authorize?prompt=login`,
      redirectUri: `http://127.0.0.1:${port}/callback`,
    });
    const request = { owner: 'node-5', config };
    const { flowId, authorizationUrl } = await oauth.authorize(request);
    const url = new URL(authorizationUrl);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      prompt: 'login',
      response_type: 'code',
      client_id: 'app',
      redirect_uri: `http://127.0.0.1:${port}/callback`,
      scope: 'read',
      code_challenge_method: 'S256',
    });
    challenge = url.searchParams.get('code_challenge');
    const state = url.searchParams.get('state') ?? '';
    const waiting = oauth.wait(flowId);

    // A redirect with another state is ignored; the right one finishes the sign-in.
    const wrong = await fetch(`http://127.0.0.1:${port}/callback?code=the-code&state=other`);
    expect(wrong.status).toBe(400);
    const page = await fetch(`http://127.0.0.1:${port}/callback?code=the-code&state=${state}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('You can close this tab');
    await expect(waiting).resolves.toMatchObject({ hasToken: true, canRefresh: true });
    expect(received[0].params).toMatchObject({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: `http://127.0.0.1:${port}/callback`,
    });
    expect(await oauth.accessToken(request)).toBe('access-1');

    // The listener is closed once the sign-in is done.
    await expect(fetch(`http://127.0.0.1:${port}/callback`)).rejects.toThrow();
  });

  it('reports sign-in errors, cancels and checks the redirect address', async () => {
    const port = await freePort();
    const config = clientCredentials({
      grantType: 'authorization_code',
      authUrl: `${base}/authorize`,
      redirectUri: `http://localhost:${port}/cb`,
    });
    const first = await oauth.authorize({ owner: 'node-1', config });
    const failed = oauth.wait(first.flowId);
    const state = new URL(first.authorizationUrl).searchParams.get('state');
    await fetch(`http://127.0.0.1:${port}/cb?error=access_denied&error_description=User%20said%20no&state=${state}`);
    await expect(failed).rejects.toThrow('The sign-in failed: User said no (access_denied).');

    const second = await oauth.authorize({ owner: 'node-1', config });
    const cancelled = oauth.wait(second.flowId);
    oauth.cancel(second.flowId);
    await expect(cancelled).rejects.toThrow('cancelled');
    expect(() => oauth.wait(second.flowId)).toThrow('start it again');

    await expect(
      oauth.authorize({ owner: 'node-1', config: { ...config, redirectUri: 'https://example.com/callback' } }),
    ).rejects.toThrow('must be a local http:// address with a port');
  });

  it('signs in with the device code by polling until the user approves', async () => {
    pending = 2;
    const config = clientCredentials({ grantType: 'device_code', authUrl: `${base}/device`, clientAuth: 'body' });
    const started = await oauth.authorize({ owner: 'node-1', config });
    expect(started.userCode).toBe('ABCD-EFGH');
    expect(started.verificationUri).toBe('https://id.example.com/device');
    expect(started.authorizationUrl).toBe('https://id.example.com/device?user_code=ABCD-EFGH');
    expect(started.expiresAt).toBeGreaterThan(Date.now() + 590_000);

    const status = await oauth.wait(started.flowId);
    expect(status).toMatchObject({ hasToken: true, canRefresh: true });
    expect(received[0].params).toEqual({ scope: 'read', client_id: 'app', client_secret: 's3cret' });
    const polls = received.filter((entry) => entry.params.grant_type === 'urn:ietf:params:oauth:grant-type:device_code');
    expect(polls).toHaveLength(3);
    expect(polls[0].params).toMatchObject({ device_code: 'dev-ok', client_id: 'app' });
    await expect(oauth.accessToken({ owner: 'node-1', config })).resolves.toBe('access-1');
    await expect(oauth.fetchToken({ owner: 'node-1', config })).rejects.toThrow('needs a sign-in');
  });

  it('reports declined, expired and cancelled device sign-ins', async () => {
    const config = (code: string) => clientCredentials({ grantType: 'device_code', authUrl: `${base}/device?code=${code}` });
    const denied = await oauth.authorize({ owner: 'node-1', config: config('dev-denied') });
    await expect(oauth.wait(denied.flowId)).rejects.toThrow('The sign-in was declined.');
    const expired = await oauth.authorize({ owner: 'node-1', config: config('dev-expired') });
    await expect(oauth.wait(expired.flowId)).rejects.toThrow('The code expired');

    pending = 1000;
    const cancelled = await oauth.authorize({ owner: 'node-1', config: config('dev-ok') });
    const waiting = oauth.wait(cancelled.flowId);
    oauth.cancel(cancelled.flowId);
    await expect(waiting).rejects.toThrow('cancelled');
    const polls = received.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received.length).toBe(polls);

    await expect(oauth.authorize({ owner: 'node-1', config: config('broken') })).rejects.toThrow('returned no device_code');
    await expect(
      oauth.authorize({ owner: 'node-1', config: { ...config('dev-ok'), authUrl: '' } }),
    ).rejects.toThrow('device authorization URL');
    await expect(oauth.accessToken({ owner: 'node-1', config: config('dev-ok') })).rejects.toThrow('Get new access token');
  });

  it('adds the access token to requests sent by the client', async () => {
    const client = new HttpClientService(oauth);
    const response = await client.send({
      method: 'GET',
      url: `${base}/echo`,
      headers: [],
      oauth: { owner: 'tab-1', config: clientCredentials() },
    });
    expect(response.body).toBe('Bearer access-1');

    // A header set by the user wins.
    const own = await client.send({
      method: 'GET',
      url: `${base}/echo`,
      headers: [{ name: 'Authorization', value: 'Bearer mine' }],
      oauth: { owner: 'tab-1', config: clientCredentials() },
    });
    expect(own.body).toBe('Bearer mine');
    client.onModuleDestroy();
  });
});
