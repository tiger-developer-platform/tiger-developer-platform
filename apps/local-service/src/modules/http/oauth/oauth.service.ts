import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import type {
  HttpOAuthAuthorization,
  HttpOAuthConfig,
  HttpOAuthRequest,
  HttpOAuthTokenStatus,
} from '@tiger-developer-platform/contracts';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Agent, fetch } from 'undici';

import { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpCertificatesService } from '../certificates/http-certificates.service';
import { HttpProxyService } from '../proxy/http-proxy.service';
import { OAuthTokenStore, type StoredToken } from './oauth-token-store';

/** Redirect address used when the settings give none. */
export const DEFAULT_REDIRECT_URI = 'http://localhost:47689/callback';

/** How long the service waits for the browser sign-in. */
const AUTHORIZE_TIMEOUT_MS = 5 * 60 * 1000;
/** Device code: the polling interval when the server gives none (RFC 8628), and the added wait on "slow_down". */
const DEVICE_INTERVAL_MS = 5_000;
const DEVICE_SLOW_DOWN_MS = 5_000;
/** Device code: the longest wait when the server gives no expiry, and the longest the service accepts. */
const DEVICE_DEFAULT_EXPIRY_MS = 10 * 60 * 1000;
const DEVICE_MAX_EXPIRY_MS = 30 * 60 * 1000;
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const TOKEN_TIMEOUT_MS = 30_000;
/** A token this close to expiring is renewed before it is used. */
const EXPIRY_MARGIN_MS = 30_000;

const base64Url = (bytes: Buffer) => bytes.toString('base64url');

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function httpUrl(value: string | undefined, label: string): URL {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new BadRequestException(`Enter the ${label} (an http:// or https:// address).`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException(`The ${label} must be an http:// or https:// address.`);
  }
  return url;
}

/** The redirect address; it must be a loopback http:// address with a port, which the service listens on. */
function loopbackRedirect(value: string | undefined): URL {
  let url: URL;
  try {
    url = new URL(value || DEFAULT_REDIRECT_URI);
  } catch {
    throw new BadRequestException('The redirect URL is not a valid address.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'http:' || !loopback || !url.port) {
    throw new BadRequestException(
      `The redirect URL must be a local http:// address with a port, such as ${DEFAULT_REDIRECT_URI}, so that the app can receive the sign-in.`,
    );
  }
  return url;
}

/** Hosts to listen on for a loopback name ("localhost" may resolve to either). */
const listenHosts = (hostname: string) =>
  hostname === 'localhost' ? ['127.0.0.1', '::1'] : hostname === '[::1]' ? ['::1'] : ['127.0.0.1'];

function resultPage(title: string, message: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font:15px system-ui,sans-serif;background:#10131a;color:#d5d8df;display:grid;place-items:center;height:100vh;margin:0}
main{max-width:460px;padding:24px;border:1px solid #252a33;border-radius:10px;background:#171b24}h1{font-size:17px;margin:0 0 8px}</style>
</head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
}

/** The token endpoint answered with an OAuth error ("authorization_pending", "invalid_grant", ...). */
class TokenEndpointError extends BadGatewayException {
  constructor(
    message: string,
    readonly oauthError: string | null,
  ) {
    super(message);
  }
}

interface Flow {
  id: string;
  request: HttpOAuthRequest;
  /** Authorization code: the loopback address listened on, with state and PKCE verifier. */
  redirect: URL | null;
  state: string;
  verifier: string | null;
  servers: Server[];
  /** Device code: the next poll of the token endpoint. */
  poll: NodeJS.Timeout | null;
  timer: NodeJS.Timeout;
  promise: Promise<HttpOAuthTokenStatus>;
  resolve: (status: HttpOAuthTokenStatus) => void;
  reject: (error: Error) => void;
  exchanging: boolean;
}

/**
 * OAuth 2.0 for the HTTP client: gets tokens (client credentials, password,
 * authorization code with PKCE), renews them with refresh tokens, and gives
 * the client the owner's access token when a request is sent. Tokens stay in
 * the service; the UI only sees their status.
 */
@Injectable()
export class OAuthService implements OnModuleDestroy {
  private readonly logger = new Logger(OAuthService.name);
  private readonly tokens: OAuthTokenStore;
  private readonly flows = new Map<string, Flow>();
  private insecureAgent: Agent | null = null;

  constructor(
    storage: StorageService,
    credentials: CredentialService,
    @Optional() private readonly certificates?: HttpCertificatesService,
    @Optional() private readonly proxy?: HttpProxyService,
  ) {
    this.tokens = new OAuthTokenStore(storage, credentials);
  }

  onModuleDestroy() {
    for (const flow of this.flows.values()) this.finish(flow, new Error('The app is closing.'));
    void this.insecureAgent?.close();
  }

  /** Identifies the settings a token was issued for; other settings do not use it. */
  static fingerprint(config: HttpOAuthConfig): string {
    const parts = [config.grantType, config.authUrl ?? '', config.tokenUrl, config.clientId, config.scope ?? '', config.username ?? ''];
    return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
  }

  private current(request: HttpOAuthRequest): StoredToken | null {
    const token = this.tokens.get(request.owner);
    return token && token.fingerprint === OAuthService.fingerprint(request.config) ? token : null;
  }

  status(request: HttpOAuthRequest): HttpOAuthTokenStatus {
    const token = this.current(request);
    return {
      hasToken: token !== null,
      expiresAt: token?.expiresAt ?? null,
      scope: token?.scope ?? null,
      canRefresh: Boolean(token?.refreshToken),
      preview: token ? `${token.accessToken.slice(0, 6)}…` : null,
    };
  }

  clear(owner: string): void {
    this.tokens.delete(owner);
  }

  move(from: string, to: string): void {
    this.tokens.move(from, to);
  }

  /** Gets a new token without a browser (client credentials or password). */
  async fetchToken(request: HttpOAuthRequest): Promise<HttpOAuthTokenStatus> {
    const { config } = request;
    if (config.grantType === 'authorization_code' || config.grantType === 'device_code') {
      throw new BadRequestException('This grant needs a sign-in in the browser.');
    }
    const params: Record<string, string> = { grant_type: config.grantType };
    if (config.grantType === 'password') {
      params.username = config.username ?? '';
      params.password = config.password ?? '';
    }
    if (config.scope) params.scope = config.scope;
    await this.requestToken(request, params);
    return this.status(request);
  }

  /** Renews the token with its refresh token. */
  async refresh(request: HttpOAuthRequest): Promise<HttpOAuthTokenStatus> {
    const token = this.current(request);
    if (!token?.refreshToken) throw new BadRequestException('There is no refresh token; get a new access token.');
    await this.requestToken(request, { grant_type: 'refresh_token', refresh_token: token.refreshToken }, token);
    return this.status(request);
  }

  /** The access token to send: renewed or fetched when it is missing or expiring. */
  async accessToken(request: HttpOAuthRequest): Promise<string> {
    const token = this.current(request);
    if (token && (token.expiresAt === null || token.expiresAt - EXPIRY_MARGIN_MS > Date.now())) return token.accessToken;
    if (token?.refreshToken) {
      try {
        await this.refresh(request);
        return this.current(request)!.accessToken;
      } catch (error) {
        this.logger.warn(`OAuth token of ${request.owner} could not be refreshed: ${String(error)}`);
      }
    }
    if (request.config.grantType !== 'authorization_code' && request.config.grantType !== 'device_code') {
      await this.fetchToken(request);
      return this.current(request)!.accessToken;
    }
    throw new BadRequestException(
      token
        ? 'The OAuth 2.0 access token has expired. Open the Auth settings and choose "Get new access token".'
        : 'There is no OAuth 2.0 access token yet. Open the Auth settings and choose "Get new access token".',
    );
  }

  // -------------------------------------------------------------------------
  // Authorization code
  // -------------------------------------------------------------------------

  /**
   * Starts a sign-in and returns the page to open: for the authorization code
   * the service listens on the redirect address, for the device code it polls
   * the token endpoint until the user has approved.
   */
  async authorize(request: HttpOAuthRequest): Promise<HttpOAuthAuthorization> {
    const { config } = request;
    if (config.grantType === 'device_code') return this.authorizeDevice(request);
    if (config.grantType !== 'authorization_code') throw new BadRequestException('Only the authorization code and device code grants sign in.');
    const authUrl = httpUrl(config.authUrl, 'authorization URL');
    httpUrl(config.tokenUrl, 'token URL');
    const redirect = loopbackRedirect(config.redirectUri);

    // One sign-in per address at a time: a new one replaces the old.
    for (const flow of this.flows.values()) {
      if (flow.redirect?.port === redirect.port) this.finish(flow, new Error('A new sign-in was started.'));
    }

    const state = base64Url(randomBytes(24));
    const verifier = config.usePkce === false ? null : base64Url(randomBytes(32));
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', config.clientId);
    authUrl.searchParams.set('redirect_uri', redirect.toString());
    if (config.scope) authUrl.searchParams.set('scope', config.scope);
    authUrl.searchParams.set('state', state);
    if (verifier) {
      authUrl.searchParams.set('code_challenge', base64Url(createHash('sha256').update(verifier).digest()));
      authUrl.searchParams.set('code_challenge_method', 'S256');
    }

    const flow = this.createFlow(request, AUTHORIZE_TIMEOUT_MS, 'The sign-in was not finished within 5 minutes.');
    flow.redirect = redirect;
    flow.state = state;
    flow.verifier = verifier;

    try {
      flow.servers = await this.listen(flow);
    } catch (error) {
      clearTimeout(flow.timer);
      throw error;
    }
    this.flows.set(flow.id, flow);
    return { flowId: flow.id, authorizationUrl: authUrl.toString() };
  }

  private createFlow(request: HttpOAuthRequest, timeoutMs: number, timeoutMessage: string): Flow {
    let resolve!: Flow['resolve'];
    let reject!: Flow['reject'];
    const promise = new Promise<HttpOAuthTokenStatus>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    promise.catch(() => undefined); // Nobody may be waiting.
    const flow: Flow = {
      id: randomUUID(),
      request,
      redirect: null,
      state: '',
      verifier: null,
      servers: [],
      poll: null,
      timer: setTimeout(() => this.finish(flow, new Error(timeoutMessage)), timeoutMs),
      promise,
      resolve,
      reject,
      exchanging: false,
    };
    flow.timer.unref();
    return flow;
  }

  // -------------------------------------------------------------------------
  // Device code (RFC 8628)
  // -------------------------------------------------------------------------

  /** Asks for a device and user code, then polls the token endpoint in the background. */
  private async authorizeDevice(request: HttpOAuthRequest): Promise<HttpOAuthAuthorization> {
    const { config } = request;
    const deviceUrl = httpUrl(config.authUrl, 'device authorization URL');
    httpUrl(config.tokenUrl, 'token URL');

    // One device sign-in per owner at a time: a new one replaces the old.
    for (const flow of this.flows.values()) {
      if (flow.poll !== null && flow.request.owner === request.owner) this.finish(flow, new Error('A new sign-in was started.'));
    }

    const params: Record<string, string> = {};
    if (config.scope) params.scope = config.scope;
    const { status, text, data } = await this.postForm(config, deviceUrl, params, 'device authorization endpoint');
    const errorText = typeof data.error === 'string' ? data.error : null;
    if (status < 200 || status >= 300 || errorText) {
      throw new BadGatewayException(`The device authorization endpoint answered ${status}${errorDetail(data, text)}.`);
    }
    const deviceCode = typeof data.device_code === 'string' ? data.device_code : '';
    const userCode = typeof data.user_code === 'string' ? data.user_code : '';
    // "verification_url" is what some providers (e.g. Google) send instead.
    const verification = [data.verification_uri, data.verification_url].find((value): value is string => typeof value === 'string');
    if (!deviceCode || !userCode || !verification) {
      throw new BadGatewayException('The device authorization endpoint returned no device_code, user_code or verification_uri.');
    }
    const verificationUri = httpUrl(verification, 'verification address').toString();
    const complete = typeof data.verification_uri_complete === 'string' ? data.verification_uri_complete : null;
    const expiresIn = Number(data.expires_in);
    const lifetime = Number.isFinite(expiresIn) && expiresIn > 0 ? Math.min(expiresIn * 1000, DEVICE_MAX_EXPIRY_MS) : DEVICE_DEFAULT_EXPIRY_MS;
    const interval = Number(data.interval);
    let wait = Number.isFinite(interval) && interval > 0 ? interval * 1000 : DEVICE_INTERVAL_MS;

    const flow = this.createFlow(request, lifetime, 'The code expired before the sign-in was approved; start it again.');
    this.flows.set(flow.id, flow);

    const poll = async () => {
      if (!this.flows.has(flow.id)) return;
      try {
        await this.requestToken(request, { grant_type: DEVICE_GRANT, device_code: deviceCode });
        this.finish(flow, this.status(request));
      } catch (error) {
        if (!this.flows.has(flow.id)) return;
        const code = error instanceof TokenEndpointError ? error.oauthError : null;
        if (code === 'authorization_pending' || code === 'slow_down') {
          if (code === 'slow_down') wait += DEVICE_SLOW_DOWN_MS;
          schedule();
          return;
        }
        const message =
          code === 'access_denied'
            ? 'The sign-in was declined.'
            : code === 'expired_token'
              ? 'The code expired before the sign-in was approved; start it again.'
              : error instanceof Error
                ? error.message
                : String(error);
        this.finish(flow, code === 'access_denied' || code === 'expired_token' ? new BadRequestException(message) : (error as Error));
      }
    };
    const schedule = () => {
      flow.poll = setTimeout(() => void poll(), wait);
      flow.poll.unref();
    };
    schedule();

    return {
      flowId: flow.id,
      authorizationUrl: complete ? httpUrl(complete, 'verification address').toString() : verificationUri,
      userCode,
      verificationUri,
      expiresAt: Date.now() + lifetime,
    };
  }

  /** Resolves once the browser sign-in is finished and the token is stored. */
  wait(flowId: string): Promise<HttpOAuthTokenStatus> {
    const flow = this.flows.get(flowId);
    if (!flow) throw new NotFoundException('This sign-in has ended; start it again.');
    return flow.promise;
  }

  cancel(flowId: string): void {
    const flow = this.flows.get(flowId);
    if (flow) this.finish(flow, new Error('The sign-in was cancelled.'));
  }

  private async listen(flow: Flow): Promise<Server[]> {
    const servers: Server[] = [];
    let lastError: unknown = null;
    const redirect = flow.redirect!;
    for (const host of listenHosts(redirect.hostname)) {
      const server = createServer((req, res) => void this.handleRedirect(flow, req, res));
      try {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(Number(redirect.port), host, () => resolve());
        });
        servers.push(server);
      } catch (error) {
        lastError = error;
      }
    }
    if (servers.length === 0) {
      const code = (lastError as NodeJS.ErrnoException | null)?.code;
      throw new BadRequestException(
        code === 'EADDRINUSE'
          ? `Port ${redirect.port} is in use; choose another redirect URL.`
          : `The redirect address could not be opened: ${String(lastError)}`,
      );
    }
    return servers;
  }

  private async handleRedirect(flow: Flow, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const redirect = flow.redirect!;
    const url = new URL(req.url ?? '/', redirect);
    const reply = (status: number, title: string, message: string) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
      res.end(resultPage(title, message));
    };
    if (url.pathname !== redirect.pathname) {
      reply(404, 'Not found', 'This address only receives the sign-in.');
      return;
    }
    if (flow.exchanging) {
      reply(409, 'Sign-in in progress', 'The sign-in is already being finished.');
      return;
    }
    const error = url.searchParams.get('error');
    if (error) {
      const description = url.searchParams.get('error_description');
      const message = `The sign-in failed: ${description ? `${description} (${error})` : error}.`;
      reply(400, 'Sign-in failed', message);
      this.finish(flow, new BadRequestException(message));
      return;
    }
    const code = url.searchParams.get('code');
    if (!code || url.searchParams.get('state') !== flow.state) {
      reply(400, 'Sign-in not recognised', 'This answer does not belong to the sign-in that is waiting.');
      return;
    }
    flow.exchanging = true;
    try {
      const params: Record<string, string> = {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirect.toString(),
      };
      if (flow.verifier) params.code_verifier = flow.verifier;
      await this.requestToken(flow.request, params);
      reply(200, 'Signed in', 'You can close this tab and return to Tiger Developer Platform.');
      this.finish(flow, this.status(flow.request));
    } catch (exchangeError) {
      const message = exchangeError instanceof Error ? exchangeError.message : String(exchangeError);
      reply(502, 'Sign-in failed', message);
      this.finish(flow, exchangeError instanceof Error ? exchangeError : new Error(message));
    }
  }

  private finish(flow: Flow, result: HttpOAuthTokenStatus | Error): void {
    if (!this.flows.has(flow.id) && flow.servers.length === 0) return;
    this.flows.delete(flow.id);
    clearTimeout(flow.timer);
    if (flow.poll) clearTimeout(flow.poll);
    flow.poll = null;
    for (const server of flow.servers) {
      server.close();
      server.closeAllConnections();
    }
    flow.servers = [];
    if (result instanceof Error) flow.reject(result);
    else flow.resolve(result);
  }

  // -------------------------------------------------------------------------
  // Token endpoint
  // -------------------------------------------------------------------------

  private async requestToken(request: HttpOAuthRequest, params: Record<string, string>, previous?: StoredToken): Promise<void> {
    const { config } = request;
    const url = httpUrl(config.tokenUrl, 'token URL');
    const { status, text, data } = await this.postForm(config, url, params, 'token endpoint');
    const errorText = typeof data.error === 'string' ? data.error : null;
    if (status < 200 || status >= 300 || errorText) {
      throw new TokenEndpointError(`The token endpoint answered ${status}${errorDetail(data, text)}.`, errorText);
    }
    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw new BadGatewayException('The token endpoint returned no access_token.');
    }
    const expiresIn = Number(data.expires_in);
    this.tokens.set(request.owner, {
      fingerprint: OAuthService.fingerprint(config),
      accessToken: data.access_token,
      refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : (previous?.refreshToken ?? null),
      expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : null,
      scope: typeof data.scope === 'string' ? data.scope : (previous?.scope ?? config.scope ?? null),
    });
  }

  /** Posts a form with the client credentials (Basic header or body, as set) to an OAuth endpoint. */
  private async postForm(
    config: HttpOAuthConfig,
    url: URL,
    params: Record<string, string>,
    label: string,
  ): Promise<{ status: number; text: string; data: Record<string, unknown> }> {
    const body = new URLSearchParams(params);
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    if (config.clientSecret && (config.clientAuth ?? 'basic') === 'basic') {
      const credentials = `${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`;
      headers.authorization = `Basic ${Buffer.from(credentials).toString('base64')}`;
    } else {
      body.set('client_id', config.clientId);
      if (config.clientSecret) body.set('client_secret', config.clientSecret);
    }

    let response: Awaited<ReturnType<typeof fetch>>;
    let text: string;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: body.toString(),
        signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
        // Token endpoints may require a client certificate too.
        dispatcher: this.proxy
          ? this.proxy.dispatcher(config.insecure === true)
          : this.certificates?.dispatcher(config.insecure === true) ??
          (config.insecure ? (this.insecureAgent ??= new Agent({ connect: { rejectUnauthorized: false } })) : undefined),
      });
      text = await response.text();
    } catch (error) {
      const cause = (error as { cause?: { message?: string } }).cause?.message;
      throw new BadGatewayException(`The ${label} could not be reached: ${cause ?? (error as Error).message}`);
    }
    return { status: response.status, text, data: parseTokenResponse(text) };
  }
}

/** ": description (error)" from an OAuth error answer, or the start of the body. */
function errorDetail(data: Record<string, unknown>, text: string): string {
  const errorText = typeof data.error === 'string' ? data.error : null;
  const description = typeof data.error_description === 'string' ? data.error_description : null;
  const detail = errorText ? (description ? `${description} (${errorText})` : errorText) : text.slice(0, 300);
  return detail ? `: ${detail}` : '';
}

/** Token responses are JSON; some servers (e.g. GitHub without Accept) answer form-encoded. */
function parseTokenResponse(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch {
    if (text.includes('=')) return Object.fromEntries(new URLSearchParams(text));
  }
  return {};
}
