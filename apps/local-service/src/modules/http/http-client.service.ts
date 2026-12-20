import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  type OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { readFile, stat } from 'node:fs/promises';
import { STATUS_CODES } from 'node:http';
import type {
  HttpHeader,
  HttpMultipartFile,
  HttpMultipartPart,
  HttpSendRequest,
  HttpSendResponse,
} from '@tiger-developer-platform/contracts';
import {
  Agent,
  type Dispatcher,
  fetch,
  FormData,
  getGlobalDispatcher,
  Headers,
  request as undiciRequest,
  Response,
} from 'undici';

import { HttpCertificatesService } from './certificates/http-certificates.service';
import { OAuthService } from './oauth/oauth.service';
import { HttpProxyService } from './proxy/http-proxy.service';
import { agentOptions, isDefaultTransport, tlsConnectOptions, type Transport, toTransport, transportKey } from './transport';

/** Bodies larger than this are cut off (the size is still reported). */
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
/** Redirects followed when the request does not say (as in Postman). */
export const DEFAULT_MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Headers dropped on a redirect to another origin (Authorization stays when asked to). */
const CROSS_ORIGIN_DROPPED = ['authorization', 'cookie', 'proxy-authorization'];
/** Headers that describe the body, dropped when a redirect switches to GET. */
const BODY_HEADERS = ['content-type', 'content-encoding', 'content-language', 'content-location'];
/** Most a multipart body's files may add up to. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

/** TLS errors that "Accept any certificate" gets past. */
const CERTIFICATE_ERRORS = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** Headers fetch manages itself; sending them would fail the request. */
const MANAGED_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'content-length']);

/** Content types shown as text; everything else comes back as base64. */
export function isTextual(contentType: string | null): boolean {
  if (!contentType) return true;
  const type = contentType.split(';')[0].trim().toLowerCase();
  return (
    type.startsWith('text/') ||
    /[/+](json|xml|javascript|ecmascript|yaml|x-yaml|csv|graphql|html)$/.test(type) ||
    type === 'application/x-www-form-urlencoded' ||
    type === 'application/x-ndjson'
  );
}

/**
 * Sends HTTP requests for the HTTP client module. The request runs here, not in
 * the browser, so any address can be called without CORS restrictions.
 */
@Injectable()
export class HttpClientService implements OnModuleDestroy {
  /** Agents for transports other than the default (made on first use). */
  private readonly agents = new Map<string, Agent>();

  constructor(
    @Optional() private readonly oauth?: OAuthService,
    @Optional() private readonly certificates?: HttpCertificatesService,
    @Optional() private readonly proxy?: HttpProxyService,
  ) {}

  /**
   * The proxy route when one is set up, else client certificates, else an
   * agent of the transport's own (undefined: the global one will do).
   */
  dispatcher(how: Transport | boolean): Dispatcher | undefined {
    const transport = toTransport(how);
    if (this.proxy) return this.proxy.dispatcher(transport);
    const withCertificates = this.certificates?.dispatcher(transport);
    if (withCertificates) return withCertificates;
    if (isDefaultTransport(transport)) return undefined;
    const key = transportKey(transport);
    let agent = this.agents.get(key);
    if (!agent) {
      agent = new Agent({ connect: tlsConnectOptions(transport), ...agentOptions(transport) });
      this.agents.set(key, agent);
    }
    return agent;
  }

  onModuleDestroy() {
    for (const agent of this.agents.values()) void agent.close();
    this.agents.clear();
  }

  /**
   * Sends the request. `cancel` aborts it (also while the body is read),
   * for example when the app that asked for it goes away.
   */
  async send(request: HttpSendRequest, cancel?: AbortSignal): Promise<HttpSendResponse> {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      throw new BadRequestException(`Not a valid URL: ${request.url}`);
    }
    if (request.encodeUrl) url = encodedUrl(url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new BadRequestException('Only http:// and https:// addresses can be called.');
    }
    const multipart = request.multipart ?? null;
    const hasBody = (request.body !== undefined && request.body !== null && request.body !== '') || multipart !== null;
    if (hasBody && request.method === 'HEAD') throw new BadRequestException('HEAD requests cannot have a body.');
    if (multipart && request.body) throw new BadRequestException('Send either a body or multipart fields, not both.');

    const headers = new Headers();
    for (const header of request.headers) {
      const name = header.name.toLowerCase();
      if (MANAGED_HEADERS.has(name)) continue;
      // The boundary of a multipart body is set when it is sent.
      if (multipart && name === 'content-type' && header.value.toLowerCase().startsWith('multipart/')) continue;
      headers.append(header.name, header.value);
    }
    if (request.oauth && !headers.has('authorization')) {
      if (!this.oauth) throw new BadRequestException('OAuth 2.0 is not available.');
      headers.set('authorization', `Bearer ${await this.oauth.accessToken(request.oauth)}`);
    }
    if (cancel?.aborted) throw cancelled();
    const body = multipart ? await formData(multipart) : hasBody ? request.body : undefined;

    const transport: Transport = {
      insecure: request.insecure === true,
      ...(request.http2 ? { http2: true } : {}),
      ...(request.tlsDisabledProtocols ? { tlsDisabledProtocols: request.tlsDisabledProtocols } : {}),
      ...(request.ciphers?.length ? { ciphers: request.ciphers } : {}),
    };
    // Checks the TLS settings before anything is sent (every version turned off).
    tlsConnectOptions(transport);
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxRedirects = request.followRedirects === false ? 0 : (request.maxRedirects ?? DEFAULT_MAX_REDIRECTS);
    const started = performance.now();
    let response: SentResponse;
    let redirects = 0;
    let current = { url, method: request.method as string, headers, body: body as string | FormData | undefined };
    try {
      const signal = cancel ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancel]) : AbortSignal.timeout(timeoutMs);
      const dispatcher = this.dispatcher(transport);
      // Redirects are followed here, so that their number, method and headers follow the request's settings.
      for (;;) {
        response = await sendOnce(current, signal, dispatcher);
        const location = response.headers.get('location');
        if (request.followRedirects === false || !REDIRECT_STATUSES.has(response.status) || !location) break;
        if (redirects >= maxRedirects) {
          await discard(response);
          throw new BadGatewayException(
            `Stopped after ${maxRedirects} redirect${maxRedirects === 1 ? '' : 's'} (the limit in the request's Settings); the next one went to ${location}.`,
          );
        }
        await discard(response);
        current = redirected(current, response.status, location, {
          followOriginalMethod: request.followOriginalMethod === true,
          followAuthorizationHeader: request.followAuthorizationHeader === true,
          encodeUrl: request.encodeUrl === true,
        });
        redirects += 1;
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw cancel?.aborted ? cancelled() : this.requestError(error, timeoutMs, current.url.href);
    }
    const headersMs = performance.now() - started;

    let read: { bytes: Buffer; size: number; truncated: boolean };
    try {
      read = await readLimited(response, MAX_RESPONSE_BYTES);
    } catch (error) {
      throw cancel?.aborted ? cancelled() : this.requestError(error, timeoutMs);
    }
    const contentType = response.headers.get('content-type');
    const textual = isTextual(contentType);

    return {
      status: response.status,
      statusText: response.statusText,
      url: current.url.href,
      ...(redirects ? { redirects } : {}),
      headers: responseHeaders(response.headers),
      contentType,
      body: textual ? read.bytes.toString('utf8') : read.bytes.toString('base64'),
      bodyEncoding: textual ? 'text' : 'base64',
      size: read.size,
      truncated: read.truncated,
      headersMs: Math.round(headersMs),
      totalMs: Math.round(performance.now() - started),
    };
  }

  /** A readable error for failed requests (DNS, refused connection, TLS, timeout). */
  private requestError(error: unknown, timeoutMs: number, url?: string) {
    // Checked by shape: errors from fetch may come from another realm.
    const failure = (error ?? {}) as { name?: string; message?: string; cause?: { code?: string; message?: string } };
    if (failure.name === 'TimeoutError' || failure.name === 'AbortError') {
      return new GatewayTimeoutException(`No response within ${Math.round(timeoutMs / 1000)} s.`);
    }
    const code = failure.cause?.code;
    // Node suggests a command-line flag for system CAs, which does not apply in the app.
    const detail = (failure.cause?.message || failure.message || String(error)).replace(
      /; if the root CA is installed locally, try running Node\.js with --use-system-ca/i,
      '',
    );
    const message = code && !detail.includes(code) ? `${detail} (${code})` : detail;
    if (code && CERTIFICATE_ERRORS.has(code)) {
      return new BadGatewayException(
        `${message}. Add the server's CA under Certificates → Trusted CAs in the HTTP Client, or for a server you trust, turn on "Accept any certificate" in the request's Settings.`,
      );
    }
    // TLS 1.3 servers often just close the connection when a client certificate is missing or not accepted.
    const closed = /other side closed|ECONNRESET|socket hang up/i.test(message) && url?.startsWith('https:');
    if (/certificate required|bad certificate|unknown ca|handshake failure/i.test(message) || closed) {
      const certificate = url ? this.certificates?.matchFor(url) : null;
      return new BadGatewayException(
        certificate
          ? `${message}. The server may not accept the client certificate set up for ${certificate.host}.`
          : `${message}. If the server requires a client certificate, add one for this host under Certificates in the HTTP Client.`,
      );
    }
    const proxy = url ? this.proxy?.proxyFor(url) : null;
    if (proxy && /Proxy Authentication Required|\(407\)/i.test(detail)) {
      return new BadGatewayException(`The proxy ${proxy} needs a sign-in, or the user name or password is wrong (407).`);
    }
    return new BadGatewayException(proxy && !message.includes('proxy') ? `${message} (sent through the proxy ${proxy})` : message);
  }
}

/** What send reads from a response: fetch's, or one built by sendGetWithBody. */
interface SentResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: AsyncIterable<Uint8Array> | null;
}

/** One request of a send, before or after a redirect. */
interface Hop {
  url: URL;
  method: string;
  headers: Headers;
  body: string | FormData | undefined;
}

/** Sends one request without following redirects. */
function sendOnce(hop: Hop, signal: AbortSignal, dispatcher: Dispatcher | undefined): Promise<SentResponse> {
  // fetch refuses GET bodies (some APIs, such as Elasticsearch, use them), so those go through undici's request.
  if (hop.method === 'GET' && hop.body !== undefined && hop.body !== null) {
    return sendGetWithBody(hop.url, hop.headers, hop.body, { signal, dispatcher });
  }
  return fetch(hop.url, { method: hop.method, headers: hop.headers, body: hop.body, redirect: 'manual', signal, dispatcher });
}

/** Reads and drops the body of a response that is not shown (a redirect). */
async function discard(response: SentResponse) {
  try {
    if (response.body) for await (const chunk of response.body) void chunk;
  } catch {
    // The next request does not depend on it.
  }
}

/**
 * The request a redirect asks for. 307 and 308 keep the method and body;
 * 301, 302 and 303 switch to GET without a body (HEAD stays HEAD) unless
 * `followOriginalMethod`. On another origin, credentials are dropped
 * (Authorization stays with `followAuthorizationHeader`).
 */
export function redirected(
  hop: Hop,
  status: number,
  location: string,
  options: { followOriginalMethod: boolean; followAuthorizationHeader: boolean; encodeUrl: boolean },
): Hop {
  let url: URL;
  try {
    url = new URL(location, hop.url);
  } catch {
    throw new BadGatewayException(`The server redirected to an address that is not valid: ${location}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadGatewayException(`The server redirected to ${url.protocol} (only http:// and https:// are followed).`);
  }
  if (options.encodeUrl) url = encodedUrl(url);
  const headers = new Headers(hop.headers);
  let { method, body } = hop;
  if (status !== 307 && status !== 308 && !options.followOriginalMethod && method !== 'HEAD' && method !== 'GET') {
    method = 'GET';
    body = undefined;
    for (const name of BODY_HEADERS) headers.delete(name);
  }
  if (url.origin !== hop.url.origin) {
    for (const name of CROSS_ORIGIN_DROPPED) {
      if (name === 'authorization' && options.followAuthorizationHeader) continue;
      headers.delete(name);
    }
  }
  return { url, method, headers, body };
}

/** Characters the URL parser leaves as they are but servers often reject. */
const UNSAFE_IN_URL = /[{}|\\^`]/g;

/** The URL with those characters percent-encoded in its path and query. */
export function encodedUrl(url: URL): URL {
  const encoded = new URL(url.href);
  const encode = (part: string) => part.replace(UNSAFE_IN_URL, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  encoded.pathname = encode(url.pathname);
  if (url.search) encoded.search = encode(url.search);
  return encoded;
}

/** A GET with a body, through undici's request (redirects are not followed). */
async function sendGetWithBody(
  url: URL,
  headers: Headers,
  body: string | FormData,
  options: { signal: AbortSignal; dispatcher: Dispatcher | undefined },
): Promise<SentResponse> {
  const outgoing = new Headers(headers);
  let payload: string | Buffer;
  if (typeof body === 'string') {
    payload = body;
  } else {
    // Encodes the multipart body and its boundary.
    const encoded = new Response(body);
    outgoing.set('content-type', encoded.headers.get('content-type') ?? 'multipart/form-data');
    payload = Buffer.from(await encoded.arrayBuffer());
  }
  const dispatcher = options.dispatcher ?? getGlobalDispatcher();
  const result = await undiciRequest(url, {
    method: 'GET',
    headers: Object.fromEntries(outgoing.entries()),
    body: payload,
    signal: options.signal,
    dispatcher,
  });
  const responseHeaders = new Headers();
  for (const [name, value] of Object.entries(result.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) responseHeaders.append(name, item);
  }
  return {
    status: result.statusCode,
    statusText: result.statusText || STATUS_CODES[result.statusCode] || '',
    headers: responseHeaders,
    body: result.body,
  };
}

/** 499 (Client Closed Request): nobody is waiting for the answer any more. */
const cancelled = () => new HttpException('The request was cancelled.', 499);

/** Response headers in order; each Set-Cookie stays a separate entry. */
function responseHeaders(headers: Headers): HttpHeader[] {
  const list: HttpHeader[] = [];
  headers.forEach((value, name) => {
    if (name !== 'set-cookie') list.push({ name, value });
  });
  for (const cookie of headers.getSetCookie()) list.push({ name: 'set-cookie', value: cookie });
  return list;
}

/** The multipart body: text fields and files (read from disk or base64). */
async function formData(parts: HttpMultipartPart[]): Promise<FormData> {
  const form = new FormData();
  let total = 0;
  for (const part of parts) {
    if (!part.file) {
      form.append(part.name, part.value ?? '');
      continue;
    }
    const bytes = await fileBytes(part.file);
    total += bytes.length;
    if (total > MAX_UPLOAD_BYTES) {
      throw new BadRequestException(`The files add up to more than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
    }
    const type = part.file.contentType || 'application/octet-stream';
    form.append(part.name, new Blob([new Uint8Array(bytes)], { type }), part.file.fileName);
  }
  return form;
}

async function fileBytes(file: HttpMultipartFile): Promise<Buffer> {
  if (file.contentBase64 !== undefined) return Buffer.from(file.contentBase64, 'base64');
  if (!file.path) throw new BadRequestException(`The file "${file.fileName}" is not available; choose it again.`);
  let size: number;
  try {
    const info = await stat(file.path);
    if (!info.isFile()) throw new Error('not a file');
    size = info.size;
  } catch {
    throw new BadRequestException(`The file "${file.fileName}" was not found at ${file.path}.`);
  }
  if (size > MAX_UPLOAD_BYTES) {
    throw new BadRequestException(`"${file.fileName}" is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  }
  return readFile(file.path);
}

/** Reads the body up to `limit` bytes and counts the rest without keeping it. */
async function readLimited(response: { body: AsyncIterable<Uint8Array> | null }, limit: number) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      const bytes = Buffer.from(chunk as Uint8Array);
      size += bytes.length;
      if (kept < limit) {
        const part = bytes.subarray(0, limit - kept);
        chunks.push(part);
        kept += part.length;
      }
    }
  }
  return { bytes: Buffer.concat(chunks), size, truncated: size > kept };
}
