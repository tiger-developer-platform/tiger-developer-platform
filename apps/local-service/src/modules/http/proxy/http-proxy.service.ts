import { BadRequestException, Injectable, type OnModuleDestroy, Optional } from '@nestjs/common';
import type { HttpProxySettings, SaveHttpProxyPayload } from '@tiger-developer-platform/contracts';
import type { Socket } from 'node:net';
import { Agent, buildConnector, Dispatcher, Pool, ProxyAgent } from 'undici';

import { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { systemRoots } from '../../../core/system-certificates';
import { HttpCertificatesService } from '../certificates/http-certificates.service';
import { SecretVault } from '../variables/secret-vault';
import { agentOptions, isDefaultTransport, type Transport, tlsConnectOptions, toTransport, transportKey } from '../transport';

interface ProxyRow {
  enabled: number;
  url: string;
  username: string;
  password: string | null;
  bypass_json: string;
}

/** Local addresses are reached directly unless the list is changed. */
export const DEFAULT_BYPASS = ['localhost', '127.0.0.1', '[::1]'];

/** "host", "*.example.com" / ".example.com" (subdomains and the domain itself), or "*" (everything). */
const BYPASS_ENTRY = /^(\*|\*?\.?[a-z0-9_-]+(\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/;

/** True when requests to `hostname` skip the proxy. */
export function bypasses(hostname: string, bypass: string[]): boolean {
  const host = hostname.toLowerCase();
  return bypass.some((entry) => {
    if (entry === '*') return true;
    const suffix = entry.startsWith('*.') ? entry.slice(1) : entry.startsWith('.') ? entry : null;
    if (suffix) return host.endsWith(suffix) || host === suffix.slice(1);
    return host === entry;
  });
}

/** The proxy address without credentials; throws a readable error when it is not one. */
function proxyUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new BadRequestException('Enter the proxy address, such as http://proxy.example.com:3128.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException('The proxy address must start with http:// or https:// (SOCKS proxies are not supported).');
  }
  if (url.username || url.password) {
    throw new BadRequestException('Enter the proxy user name and password in their own fields, not in the address.');
  }
  if ((url.pathname && url.pathname !== '/') || url.search || url.hash) {
    throw new BadRequestException('The proxy address has no path: only the scheme, host and port.');
  }
  return url;
}

/** Sends each request to the dispatcher `pick` chooses for its origin. */
class RoutingDispatcher extends Dispatcher {
  constructor(
    private readonly pick: (origin: URL, upgrade: boolean) => Dispatcher,
    private readonly owned: Dispatcher[],
  ) {
    super();
  }

  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    return this.pick(new URL(String(options.origin)), Boolean(options.upgrade)).dispatch(options, handler);
  }

  close(): Promise<void>;
  close(callback: () => void): void;
  close(callback?: () => void): Promise<void> | void {
    const done = Promise.all(this.owned.map((dispatcher) => dispatcher.close())).then(() => undefined);
    if (!callback) return done;
    void done.then(callback);
  }

  destroy(): Promise<void>;
  destroy(error: Error | null): Promise<void>;
  destroy(callback: () => void): void;
  destroy(error: Error | null, callback: () => void): void;
  destroy(first?: Error | null | (() => void), second?: () => void): Promise<void> | void {
    const error = typeof first === 'function' ? null : (first ?? null);
    const callback = typeof first === 'function' ? first : second;
    const done = Promise.all(this.owned.map((dispatcher) => dispatcher.destroy(error))).then(() => undefined);
    if (!callback) return done;
    void done.then(callback);
  }
}

/**
 * The proxy setting of the HTTP client, and the connections every request
 * and OAuth token call goes through: direct, or through the proxy, always
 * with the client certificates and CAs that are set up.
 *
 * https targets go through a CONNECT tunnel, and TLS is then started on it
 * with the certificate connector, so client certificates still work. http
 * targets are sent to an http proxy as plain proxy requests (many proxies
 * allow CONNECT only to port 443).
 */
@Injectable()
export class HttpProxyService implements OnModuleDestroy {
  private readonly vault: SecretVault;
  /** By "accept any certificate"; rebuilt when the proxy, certificates or CAs change. */
  private readonly routes = new Map<string, Dispatcher>();
  private directAgents = new Map<string, Agent>();
  private settingsCache: { row: ProxyRow | null } | null = null;
  private readonly unsubscribe: (() => void) | null;

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
    @Optional() private readonly certificates?: HttpCertificatesService,
  ) {
    this.vault = new SecretVault(credentials);
    this.unsubscribe = this.certificates?.onChange(() => this.reset()) ?? null;
  }

  onModuleDestroy() {
    this.unsubscribe?.();
    this.reset();
  }

  private reset(): void {
    for (const route of this.routes.values()) void route.close();
    this.routes.clear();
    for (const agent of this.directAgents.values()) void agent.close();
    this.directAgents.clear();
    this.settingsCache = null;
  }

  private row(): ProxyRow | null {
    if (!this.settingsCache) {
      const row = this.storage.getDatabase().prepare('SELECT * FROM http_proxy WHERE id = 1').get() as ProxyRow | undefined;
      this.settingsCache = { row: row ?? null };
    }
    return this.settingsCache.row;
  }

  get(): HttpProxySettings {
    const row = this.row();
    return {
      enabled: row?.enabled === 1,
      url: row?.url ?? '',
      username: row?.username ?? '',
      hasPassword: Boolean(row?.password),
      bypass: row ? (JSON.parse(row.bypass_json) as string[]) : DEFAULT_BYPASS,
    };
  }

  save(payload: SaveHttpProxyPayload): HttpProxySettings {
    const url = payload.url.trim();
    if (payload.enabled || url) proxyUrl(url);
    const bypass = [...new Set(payload.bypass.map((entry) => entry.trim().toLowerCase()).filter(Boolean))];
    const invalid = bypass.find((entry) => !BYPASS_ENTRY.test(entry));
    if (invalid) {
      throw new BadRequestException(`"${invalid}" is not a host name: use names such as localhost, api.internal or *.corp.example.`);
    }
    const previous = this.row();
    const password =
      payload.password === undefined ? (previous?.password ?? null) : payload.password ? this.vault.encrypt(payload.password) : null;
    this.storage
      .getDatabase()
      .prepare(
        `INSERT INTO http_proxy (id, enabled, url, username, password, bypass_json, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, url = excluded.url, username = excluded.username,
           password = excluded.password, bypass_json = excluded.bypass_json, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(payload.enabled ? 1 : 0, url, payload.username.trim(), password, JSON.stringify(bypass));
    this.reset();
    return this.get();
  }

  /** User name and password for the proxy, for a process that connects through it itself. */
  credentials(): { username: string; password: string } | null {
    const row = this.row();
    if (!row?.username && !row?.password) return null;
    return { username: row.username, password: row.password ? this.vault.decrypt(row.password) : '' };
  }

  /** The CAs trusted on top of the built-in ones (PEM), the system's and the user's, for the same purpose. */
  addedRoots(): string[] {
    return [...new Set([...systemRoots(), ...(this.certificates?.addedRoots() ?? [])])];
  }

  /** The proxy a request to `url` goes through, or null when it goes directly. */
  proxyFor(url: string): string | null {
    const settings = this.get();
    if (!settings.enabled || !settings.url) return null;
    try {
      return bypasses(new URL(url).hostname, settings.bypass) ? null : settings.url;
    } catch {
      return null;
    }
  }

  /**
   * The dispatcher for a request (or a token call): through the proxy unless
   * the host is bypassed, with client certificates and CAs. undefined: the
   * default one will do (no proxy, certificate or CA, certificates checked).
   */
  dispatcher(how: Transport | boolean): Dispatcher | undefined {
    const transport = toTransport(how);
    const settings = this.get();
    if (!settings.enabled || !settings.url) return this.direct(transport);
    const key = transportKey(transport);
    let route = this.routes.get(key);
    if (!route) {
      route = this.buildRoute(settings, transport);
      this.routes.set(key, route);
    }
    return route;
  }

  /** Connections without a proxy: the certificate agent, or one of the transport's own. */
  private direct(transport: Transport): Dispatcher | undefined {
    const withCertificates = this.certificates?.dispatcher(transport);
    if (withCertificates) return withCertificates;
    if (isDefaultTransport(transport)) return undefined;
    const key = transportKey(transport);
    let agent = this.directAgents.get(key);
    if (!agent) {
      agent = new Agent({ connect: tlsConnectOptions(transport), ...agentOptions(transport) });
      this.directAgents.set(key, agent);
    }
    return agent;
  }

  private buildRoute(settings: HttpProxySettings, transport: Transport): Dispatcher {
    const proxy = proxyUrl(settings.url);
    const row = this.row();
    const password = row?.password ? this.vault.decrypt(row.password) : '';
    const headers: Record<string, string> = {};
    if (settings.username || password) {
      headers['proxy-authorization'] = `Basic ${Buffer.from(`${settings.username}:${password}`).toString('base64')}`;
    }
    const connector = this.certificates?.connector(transport) ?? buildConnector(tlsConnectOptions(transport));
    // Connections to the proxy itself (TLS for an https:// proxy, with the added CAs).
    const toProxy = new Pool(proxy.origin, { connect: connector });
    const tunnel = new Agent({
      ...agentOptions(transport),
      connect: (options, callback) => {
        const port = Number(options.port) || (options.protocol === 'https:' ? 443 : 80);
        const target = `${options.hostname}:${port}`;
        toProxy
          .connect({ path: target, headers: { ...headers, host: target }, opaque: null })
          .then(({ socket, statusCode }) => {
            if (statusCode !== 200) {
              socket.destroy();
              callback(
                new Error(
                  statusCode === 407
                    ? `The proxy refused the connection to ${target}: it needs a sign-in, or the user name or password is wrong (407).`
                    : `The proxy refused the connection to ${target} (${statusCode}).`,
                ),
                null,
              );
              return;
            }
            if (options.protocol !== 'https:') {
              // The tunnel is a plain TCP socket to the target.
              callback(null, socket as Socket);
              return;
            }
            connector({ ...options, httpSocket: socket } as buildConnector.Options, callback);
          })
          .catch((error: unknown) =>
            callback(new Error(`The proxy ${proxy.host} could not be reached: ${error instanceof Error ? error.message : String(error)}`), null),
          );
      },
    });
    // http targets: plain proxy requests to an http proxy (an https proxy gets a tunnel too).
    const plain =
      proxy.protocol === 'http:'
        ? new ProxyAgent({ uri: proxy.origin, proxyTunnel: false, ...(headers['proxy-authorization'] ? { token: headers['proxy-authorization'] } : {}) })
        : tunnel;
    const direct = new Agent({ connect: connector, ...agentOptions(transport) });
    return new RoutingDispatcher(
      // Upgrades (WebSocket) always go through a tunnel: plain proxy requests cannot carry them.
      (origin, upgrade) => (bypasses(origin.hostname, settings.bypass) ? direct : origin.protocol === 'https:' || upgrade ? tunnel : plain),
      [toProxy, tunnel, direct, ...(plain === tunnel ? [] : [plain])],
    );
  }
}
