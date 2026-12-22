import type { HttpHeader, HttpSendRequest, LoadBundle, LoadSample } from '@tiger-developer-platform/contracts';

import { AUTH_SECRET_FIELDS, createAuth, createRequest, resolveVariables } from './request.ts';
import type { ScenarioStepResult } from './scenario.ts';

/*
 * The requests of a load run kept one by one, with what was sent and
 * received. Memory and storage stay bounded: the first requests are kept,
 * then only failed ones up to a reserve. Secrets are masked before anything
 * is kept.
 */

/** Requests kept of a run, whatever their outcome. */
export const MAX_SAMPLES = 4000;
/** Failed requests kept on top of those. */
export const MAX_FAILED_SAMPLES = 1000;
/** Characters kept of a run (requests, then the reserve for failed ones). */
const MAX_CHARS = 16_000_000;
const MAX_FAILED_CHARS = 4_000_000;
/** Characters of a request or response body kept. */
export const SAMPLE_BODY_LIMIT = 16_000;
/** Rows of a database step kept. */
const SAMPLE_ROW_LIMIT = 20;

export const MASK = '••••••';
/** Shorter secrets are not searched for in texts: they would match everywhere. */
const MIN_SECRET = 4;

const SECRET_HEADER = /authorization|cookie|token|secret|password|api[-_]?key/i;
const SECRET_KEYS = 'password|passwd|pwd|token|access_?token|refresh_?token|id_?token|client_?secret|secret|api[-_]?key';
const JSON_SECRET = new RegExp(`("(?:${SECRET_KEYS})"\\s*:\\s*")(?:[^"\\\\]|\\\\.)*`, 'gi');
/** The same in JSON kept as a string of another JSON (servers that echo the body). */
const NESTED_JSON_SECRET = new RegExp(String.raw`(\\"(?:${SECRET_KEYS})\\"\s*:\s*\\")(?:\\\\\\"|\\[^"]|[^\\"])*`, 'gi');
const FORM_SECRET = new RegExp(`((?:^|[?&])(?:${SECRET_KEYS})=)[^&#\\s]*`, 'gi');

/** The request as sent, as kept in a sample. */
export interface SampleRequest {
  headers: HttpHeader[];
  body: string | null;
  /** Fields of a multipart body (files by name). */
  parts: Array<{ name: string; value: string; file: boolean }> | null;
  /** The body here is shorter than the one sent. */
  cut: boolean;
}

/** A step result as kept in a sample. */
export type SampleResult = ScenarioStepResult & { request: SampleRequest | null };

export interface KeptSample {
  summary: LoadSample;
  /** The SampleResult as JSON. */
  detail: string;
}

/** Secret values a bundle holds: its secret variables and the auth fields of its requests. */
export function bundleSecrets(bundle: LoadBundle): string[] {
  const secrets = new Set(bundle.secrets ?? []);
  for (const item of bundle.requests) {
    const variables = { ...bundle.collectionVariables[item.collectionId], ...bundle.environmentVariables };
    for (const auth of [createRequest(item.node.request).auth, createAuth(item.inheritedAuth)]) {
      for (const field of AUTH_SECRET_FIELDS) secrets.add(resolveVariables(auth[field], variables));
    }
  }
  return [...secrets].filter((secret) => secret.length >= MIN_SECRET && !secret.includes('{{'));
}

/** Replaces the secrets in a text, also where they are escaped for a URL or JSON. */
function secretMasker(secrets: string[]): (text: string) => string {
  const forms = new Set(secrets.flatMap((secret) => [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]));
  // Longest first, so a secret that contains another is masked whole.
  const known = [...forms].sort((a, b) => b.length - a.length);
  return (text) => known.reduce((masked, secret) => (masked.includes(secret) ? masked.replaceAll(secret, MASK) : masked), text);
}

/** "Bearer ••••••": the scheme says how the request signed in, the rest is hidden. */
const maskHeader = (header: HttpHeader): HttpHeader => {
  if (!SECRET_HEADER.test(header.name)) return header;
  const scheme = /authorization/i.test(header.name) ? /^(\S+)\s+\S/.exec(header.value)?.[1] : undefined;
  return { ...header, value: scheme ? `${scheme} ${MASK}` : MASK };
};

const maskFields = (text: string) => text.replace(JSON_SECRET, `$1${MASK}`).replace(NESTED_JSON_SECRET, `$1${MASK}`).replace(FORM_SECRET, `$1${MASK}`);

export class LoadSamples {
  private readonly mask: (text: string) => string;
  private chars = 0;
  private failedChars = 0;
  private keptFailed = 0;
  /** Requests and database steps seen, kept or not. */
  private seen = 0;
  readonly kept: KeptSample[] = [];

  constructor(secrets: string[] = []) {
    const mask = secretMasker(secrets);
    this.mask = (text) => maskFields(mask(text));
  }

  add(result: ScenarioStepResult, context: { user: number; iteration: number; failed: boolean }): void {
    this.seen += 1;
    const regular = this.kept.length - this.keptFailed < MAX_SAMPLES && this.chars < MAX_CHARS;
    if (!regular && !(context.failed && this.keptFailed < MAX_FAILED_SAMPLES && this.failedChars < MAX_FAILED_CHARS)) return;

    const kept = this.sample(result, context.iteration);
    const detail = JSON.stringify(kept);
    if (regular) {
      this.chars += detail.length;
    } else {
      this.failedChars += detail.length;
      this.keptFailed += 1;
    }
    this.kept.push({
      detail,
      summary: {
        number: this.seen,
        startedAt: new Date(Date.now() - (result.totalMs ?? 0)).toISOString(),
        user: context.user,
        iteration: context.iteration,
        stepId: result.stepId,
        name: result.name || '(deleted request)',
        kind: result.kind === 'query' ? 'query' : 'request',
        method: result.method,
        url: kept.url,
        status: result.status,
        totalMs: result.totalMs,
        failed: context.failed,
      },
    });
  }

  private text(value: string): { text: string; cut: boolean } {
    // Masked before it is cut, so no part of a secret is left at the end.
    const text = this.mask(value.slice(0, SAMPLE_BODY_LIMIT * 2));
    return { text: text.slice(0, SAMPLE_BODY_LIMIT), cut: text.length > SAMPLE_BODY_LIMIT || value.length > SAMPLE_BODY_LIMIT * 2 };
  }

  private headers(headers: HttpHeader[]): HttpHeader[] {
    return headers.map((header) => maskHeader({ name: header.name, value: this.mask(header.value) }));
  }

  private request(sent: HttpSendRequest): SampleRequest {
    const headers = this.headers(sent.headers);
    // The service adds the OAuth token itself.
    if (sent.oauth && !headers.some((header) => header.name.toLowerCase() === 'authorization')) headers.push({ name: 'Authorization', value: `Bearer ${MASK}` });
    const body = typeof sent.body === 'string' ? this.text(sent.body) : null;
    const parts = sent.multipart?.map((part) =>
      part.file
        ? { name: part.name, value: part.file.fileName, file: true }
        : { name: part.name, value: SECRET_HEADER.test(part.name) ? MASK : this.text(part.value ?? '').text, file: false },
    );
    return { headers, body: body?.text ?? null, parts: parts ?? null, cut: body?.cut ?? false };
  }

  private sample(result: ScenarioStepResult, iteration: number): SampleResult {
    const { sent, ...rest } = result;
    const { response, query } = result;
    const body = response ? this.text(response.body) : null;
    const maskNullable = (value: string | null) => (value === null ? null : this.mask(value));
    return {
      ...rest,
      iteration,
      url: maskNullable(sent?.url ?? result.url),
      error: maskNullable(result.error),
      tests: result.tests.map((test) => ({
        ...test,
        label: this.mask(test.label),
        actual: test.actual === null ? null : this.text(test.actual).text,
        message: maskNullable(test.message),
      })),
      extracts: result.extracts.map((extract) => ({
        ...extract,
        value: extract.value === null ? null : SECRET_HEADER.test(extract.variable) ? MASK : this.text(extract.value).text,
      })),
      logs: result.logs.slice(0, 50).map((log) => ({ ...log, text: this.text(log.text).text })),
      data: result.data ? Object.fromEntries(Object.entries(result.data).map(([name, value]) => [name, SECRET_HEADER.test(name) ? MASK : this.mask(value)])) : null,
      request: sent ? this.request(sent) : null,
      response: response && body ? { ...response, headers: this.headers(response.headers), body: body.text, cut: response.cut || body.cut } : null,
      query: query
        ? {
            ...query,
            query: this.text(query.query).text,
            rows: query.rows.slice(0, SAMPLE_ROW_LIMIT).map((row) =>
              Object.fromEntries(
                Object.entries(row).map(([name, value]) => [
                  name,
                  value !== null && SECRET_HEADER.test(name) ? MASK : typeof value === 'string' ? this.text(value).text : value,
                ]),
              ),
            ),
            cut: query.cut || query.rows.length > SAMPLE_ROW_LIMIT,
          }
        : null,
    };
  }
}
