import type { HttpHeader, HttpSendResponse } from '@tiger-developer-platform/contracts';
import {
  AUTH_SECRET_FIELDS,
  describeAuth,
  fillVariables,
  isVariableReference,

  resolveVariables,
  toSendRequest,
  variableNames,
  withInheritedAuth,
  type HttpRequestDraft,
  type RequestAuth,
  type Variables,
} from '@tiger-developer-platform/http-engine/request';
import { generatedVariable } from '@tiger-developer-platform/http-engine/generated';
import type { ScriptLog } from '@tiger-developer-platform/http-engine/script';
import { MASK, MIN_SECRET, replaceSecretFields, SECRET_NAME, secretReplacer } from '@tiger-developer-platform/http-engine/secrets';
import type { TestResult } from '@tiger-developer-platform/http-engine/tests';

import type { VariableSource } from './variable-sources.ts';

/*
 * The report on a failed request that is sent to the AI provider. Secrets are
 * replaced with numbered placeholders; the values stay here, so a proposed
 * change that keeps or moves a secret can be filled in again.
 */

/** Characters of a body put in the report. */
const BODY_LIMIT = 12_000;
const VALUE_LIMIT = 500;
/** Stands for text the user chose not to share. */
export const NOT_SENT = '(not sent)';

const PLACEHOLDER = /\[\[secret:(\d+)\]\]/g;
const JWT = /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g;
const BEARER = /\b(Bearer\s+)([\w.~+/=-]{8,})/gi;
/** The password of "https://user:password@host". */
const URL_PASSWORD = /(:\/\/[^/@\s:]*:)([^/@\s]+)(?=@)/g;
const AUTH_SCHEME = /^(bearer|basic|digest|token|negotiate|apikey|api-key)$/i;

export class SecretHider {
  private readonly values: string[] = [];
  private readonly known: (text: string) => string;

  constructor(secrets: string[]) {
    this.known = secretReplacer(
      secrets.filter((secret) => secret.length >= MIN_SECRET && !secret.includes('{{')),
      (found) => this.hide(found),
    );
  }

  /** A placeholder for a value. References to variables stay, and so do spaces around it (they can be the problem). */
  hide(value: string): string {
    const core = value.trim();
    if (!core || isVariableReference(core) || /^\[\[secret:\d+\]\]$/.test(core)) return value;
    let index = this.values.indexOf(core);
    if (index === -1) index = this.values.push(core) - 1;
    return value.replace(core, () => `[[secret:${index + 1}]]`);
  }

  /** A text with the secrets found in it replaced. */
  text(value: string): string {
    const keepPrefix = (_match: string, prefix: string, secret: string) => prefix + this.hide(secret);
    return replaceSecretFields(this.known(value), (found) => this.hide(found))
      .replace(URL_PASSWORD, keepPrefix)
      .replace(JWT, (found) => this.hide(found))
      .replace(BEARER, keepPrefix);
  }

  /** The value of a named row or header; "Bearer [[secret:1]]" keeps the scheme. */
  named(name: string, value: string): string {
    if (!SECRET_NAME.test(name)) return this.text(value);
    if (!/authorization/i.test(name)) return this.hide(value);
    if (AUTH_SCHEME.test(value.trim())) return value;
    const [, scheme, rest] = /^(\s*\S+\s+)(\S[\s\S]*)$/.exec(value) ?? [];
    return scheme ? scheme + this.hide(rest) : this.hide(value);
  }

  /** The text with the real values back in place; throws when it cannot be used. */
  restore(value: string): string {
    if (value.includes(NOT_SENT)) throw new Error('It depends on text that was not shared.');
    return value.replace(PLACEHOLDER, (_match, number: string) => {
      const secret = this.values[Number(number) - 1];
      if (secret === undefined) throw new Error('It refers to a secret that does not exist.');
      return secret;
    });
  }
}

/** Placeholders as dots, for showing on screen. */
export const maskPlaceholders = (value: string) => value.replace(PLACEHOLDER, MASK);

export const hasPlaceholder = (value: string) => value.search(PLACEHOLDER) !== -1;

export interface ReportInput {
  request: HttpRequestDraft;
  /** Auth of the folder or collection, when the request inherits it. */
  inheritedAuth: RequestAuth | null;
  variables: Record<string, VariableSource>;
  response: HttpSendResponse | null;
  error: string | null;
  testResults: TestResult[] | null;
  scriptLogs: ScriptLog[] | null;
  sendBodies: boolean;
}

export interface AiReport {
  /** Exactly what is sent. */
  text: string;
  hider: SecretHider;
  /** The request body is not in the report as a whole, so it must not be replaced. */
  bodyIncomplete: boolean;
}

/** Whether there is something to fix: no response, an error status or a failed check. */
export const isFailure = (response: HttpSendResponse | null, error: string | null, results: TestResult[] | null) =>
  Boolean(error) || (response !== null && response.status >= 400) || (results ?? []).some((result) => !result.passed);

/** Id of a check in the report ("t1"), by its place in the request. */
export const checkId = (index: number) => `t${index + 1}`;

function base64(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
}

/** Values that must not appear anywhere in the report. */
function knownSecrets(request: HttpRequestDraft, variables: Variables, sources: Record<string, VariableSource>): string[] {
  const resolve = (text: string) => resolveVariables(text, variables);
  const { auth } = request;
  const rows = [...request.headers, ...request.params, ...request.form, ...request.multipart].filter((row) => SECRET_NAME.test(row.name));
  return [
    ...Object.entries(sources).flatMap(([name, source]) => (source.secret || SECRET_NAME.test(name) ? [source.value] : [])),
    ...AUTH_SECRET_FIELDS.flatMap((field) => [auth[field], resolve(auth[field])]),
    ...(auth.password ? [base64(`${resolve(auth.username)}:${resolve(auth.password)}`)] : []),
    ...rows.flatMap((row) => [row.value, resolve(row.value)]).map((value) => value.trim().replace(/^(bearer|basic|digest|token)\s+/i, '')),
  ]
    .map((secret) => secret.trim())
    .filter((secret) => !AUTH_SCHEME.test(secret));
}

export function buildReport(input: ReportInput): AiReport {
  const { request, response, error, sendBodies } = input;
  const variables: Variables = Object.fromEntries(Object.entries(input.variables).map(([name, source]) => [name, source.value]));
  const effective = withInheritedAuth(request, input.inheritedAuth);
  const hider = new SecretHider(knownSecrets(effective, variables, input.variables));
  let bodyIncomplete = false;

  const cut = (text: string, limit: number) =>
    text.length > limit ? `${text.slice(0, limit)}\n(cut: ${text.length - limit} more characters)` : text;
  // Hidden before it is cut, so no part of a secret is left at the end.
  const body = (text: string) => cut(hider.text(text.slice(0, BODY_LIMIT * 4)), BODY_LIMIT);
  const headerLines = (headers: HttpHeader[]) => headers.map((header) => `${header.name}: ${hider.named(header.name, header.value)}`);
  const sections: string[] = [];
  const section = (title: string, lines: string[]) => sections.push(`## ${title}\n${lines.join('\n') || '(none)'}`);
  const rowLines = (rows: Array<{ name: string; value: string; enabled: boolean }>, share = true) =>
    rows
      .filter((row) => row.name || row.value)
      .map((row) => `${row.name}: ${share ? hider.named(row.name, row.value) : NOT_SENT}${row.enabled ? '' : '  (turned off)'}`);

  // The request as edited, with its variables.
  section('Request as edited', [`method: ${request.method}`, `url: ${hider.text(request.url)}`, `bodyMode: ${request.bodyMode}`]);
  section('Headers set in the request', rowLines(request.headers));
  if (request.params.length) section('Query parameters (also part of the url)', rowLines(request.params));

  const { auth } = effective;
  section('Auth', [
    `type: ${request.auth.type}${request.auth.type === 'inherit' ? ` (from its folder or collection: ${hider.text(describeAuth(auth))})` : ''}`,
    ...(auth.type === 'bearer' ? [`token: ${hider.hide(auth.token) || '(empty)'}`] : []),
    ...(auth.type === 'basic' ? [`username: ${hider.text(auth.username) || '(empty)'}`, `password: ${hider.hide(auth.password) || '(empty)'}`] : []),
    ...(auth.type === 'apikey'
      ? [`keyName: ${auth.keyName || '(empty)'}`, `keyValue: ${hider.hide(auth.keyValue) || '(empty)'}`, `keyIn: ${auth.keyIn}`]
      : []),
    ...(auth.type === 'oauth2' ? ['The client gets the OAuth access token itself and adds it as "Authorization: Bearer".'] : []),
  ]);

  if (request.bodyMode === 'form' || request.bodyMode === 'multipart') {
    const rows = request.bodyMode === 'form' ? request.form : request.multipart.map((row) => ({ ...row, value: row.kind === 'file' ? `file ${row.file?.fileName ?? '(none chosen)'}` : row.value }));
    section('Form fields', rowLines(rows, sendBodies));
  } else if (request.bodyMode !== 'none') {
    const parts = request.bodyMode === 'graphql' ? [['GraphQL query', request.graphql.query], ['GraphQL variables', request.graphql.variables]] : [['Body', request.body]];
    for (const [title, text] of parts) {
      if (!sendBodies || text.length > BODY_LIMIT) bodyIncomplete = true;
      section(title, [sendBodies ? body(text) : `${NOT_SENT} ${text.length} characters${request.bodyMode === 'json' ? `, ${jsonState(fillVariables(text, variables))}` : ''}`]);
    }
  }

  section('Settings', [
    `followRedirects: ${request.options.followRedirects}`,
    `timeoutSeconds: ${request.options.timeoutSeconds}`,
    `httpVersion: ${request.options.httpVersion}`,
  ]);

  // Variables: the values of those in use, only the names of the others.
  const used = variableNames(JSON.stringify([effective.url, effective.headers, effective.params, effective.body, effective.graphql, effective.form, effective.multipart, effective.auth, effective.tests]));
  section(
    'Variables the request uses',
    used.map((name) => {
      const source = input.variables[name];
      if (!source) return generatedVariable(name) ? `${name}: built in, a new value on each use` : `${name}: NOT DEFINED`;
      const from = `(${source.origin})`;
      if (!source.value) return `${name}: empty ${from}`;
      return `${name}: ${source.secret || SECRET_NAME.test(name) ? 'secret value, set' : cut(hider.text(source.value), VALUE_LIMIT)} ${from}`;
    }),
  );
  const others = Object.keys(input.variables).filter((name) => !used.includes(name));
  if (others.length) section('Other variables that are defined (names only)', [others.slice(0, 100).join(', ')]);

  // What went out.
  const sent = toSendRequest(effective, variables);
  section('Request as sent (variables filled in)', [`${sent.method} ${hider.text(sent.url)}`, ...headerLines(sent.headers)]);
  if (input.scriptLogs) {
    section('Pre-request scripts ran before this request and may have changed it. Console', input.scriptLogs.slice(-30).map((log) => cut(hider.text(log.text), VALUE_LIMIT)));
  }
  if (error?.startsWith('Pre-request script failed') && request.preRequestScript.trim()) {
    section("The request's own pre-request script", [body(request.preRequestScript)]);
  }

  if (error) section('No response. Error', [hider.text(error)]);
  if (response) {
    section('Response', [
      `${response.status} ${response.statusText}`,
      `address: ${hider.text(response.url)}${response.redirects ? ` (after ${response.redirects} redirects)` : ''}`,
      `time: ${response.totalMs} ms`,
      ...headerLines(response.headers),
    ]);
    section('Response body', [
      response.bodyEncoding !== 'text'
        ? `(binary, ${response.size} bytes)`
        : !response.body
          ? '(empty)'
          : sendBodies
            ? body(response.body)
            : `${NOT_SENT} ${response.size} bytes, ${jsonState(response.body)}`,
    ]);
  }

  if (request.tests.length) {
    const results = new Map((input.testResults ?? []).map((result) => [result.id, result]));
    section(
      'Checks',
      request.tests.flatMap((row, index) => {
        if (!row.enabled) return [];
        const result = results.get(row.id);
        const readsBody = row.source === 'json' || row.source === 'body';
        const actual = result?.actual == null ? 'not found' : readsBody && !sendBodies ? NOT_SENT : cut(hider.named(row.path, result.actual), VALUE_LIMIT);
        const outcome = !result ? 'not run' : result.passed ? 'passed' : `FAILED, got: ${actual}${result.message ? ` (${hider.text(result.message)})` : ''}`;
        return [
          `${checkId(index)}: source=${row.source} path=${JSON.stringify(row.path)} operator=${row.operator} expected=${JSON.stringify(hider.named(row.path, row.expected))} -> ${outcome}`,
        ];
      }),
    );
  }
  return { text: sections.join('\n\n'), hider, bodyIncomplete };
}

function jsonState(text: string): string {
  try {
    JSON.parse(text);
    return 'valid JSON';
  } catch {
    return 'not valid JSON';
  }
}

