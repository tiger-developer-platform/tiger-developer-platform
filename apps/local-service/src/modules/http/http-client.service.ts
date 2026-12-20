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
  interceptors,
  request as undiciRequest,
  Response,
} from 'undici';

import { HttpCertificatesService } from './certificates/http-certificates.service';
import { OAuthService } from './oauth/oauth.service';
import { HttpProxyService } from './proxy/http-proxy.service';

/** Bodies larger than this are cut off (the size is still reported). */
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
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
  /** Connections that accept any certificate (made on first use). */
  private insecureAgent: Agent | null = null;

  constructor(
    @Optional() private readonly oauth?: OAuthService,
    @Optional() private readonly certificates?: HttpCertificatesService,
    @Optional() private readonly proxy?: HttpProxyService,
  ) {}

  /** The proxy route when one is set up, else client certificates, else the agent that accepts any certificate when asked to. */
  dispatcher(insecure: boolean): Dispatcher | undefined {
    if (this.proxy) return this.proxy.dispatcher(insecure);
    const withCertificates = this.certificates?.dispatcher(insecure);
    if (withCertificates) return withCertificates;
    return insecure ? (this.insecureAgent ??= new Agent({ connect: { rejectUnauthorized: false } })) : undefined;
  }

  onModuleDestroy() {
    void this.insecureAgent?.close();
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

    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const started = performance.now();
    let response: SentResponse;
    try {
      const signal = cancel ? AbortSignal.any([AbortSignal.timeout(timeoutMs), cancel]) : AbortSignal.timeout(timeoutMs);
      const dispatcher = this.dispatcher(request.insecure === true);
      const followRedirects = request.followRedirects !== false;
      response =
        // fetch refuses GET bodies (some APIs, such as Elasticsearch, use them), so those go through undici's request.
        request.method === 'GET' && body !== undefined && body !== null
          ? await sendGetWithBody(url, headers, body ?? '', { signal, dispatcher, followRedirects })
          : await fetch(url, {
              method: request.method,
              headers,
              body,
              redirect: followRedirects ? 'follow' : 'manual',
              signal,
              dispatcher,
            });
    } catch (error) {
      throw cancel?.aborted ? cancelled() : this.requestError(error, timeoutMs, url.href);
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
      url: response.url || url.toString(),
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
  url: string;
  headers: Headers;
  body: AsyncIterable<Uint8Array> | null;
}

/** A GET with a body, through undici's request (redirects followed unless told not to). */
async function sendGetWithBody(
  url: URL,
  headers: Headers,
  body: string | FormData,
  options: { signal: AbortSignal; dispatcher: Dispatcher | undefined; followRedirects: boolean },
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
  const base = options.dispatcher ?? getGlobalDispatcher();
  const dispatcher = options.followRedirects ? base.compose(interceptors.redirect({ maxRedirections: 20 })) : base;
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
  const history = (result.context as { history?: URL[] } | undefined)?.history;
  return {
    status: result.statusCode,
    statusText: result.statusText || STATUS_CODES[result.statusCode] || '',
    url: history?.at(-1)?.href ?? url.href,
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
