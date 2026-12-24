import type {
  HttpEnvironmentVariable,
  HttpHeader,
  HttpMethod,
  HttpMultipartPart,
  HttpOAuthConfig,
  HttpSendRequest,
  HttpSendResponse,
  HttpTlsProtocol,
} from '@tiger-developer-platform/contracts';

import { fillGenerated, generatedVariable } from './generated.ts';
import { createGraphql, graphqlBody, type GraphqlDraft } from './graphql.ts';
import { createExtracts, createTests, type ExtractRow, type TestRow } from './tests.ts';

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** A row of the params, headers or form tables. */
export interface KeyValue {
  id: string;
  name: string;
  value: string;
  enabled: boolean;
}

export type BodyMode = 'none' | 'json' | 'text' | 'form' | 'multipart' | 'graphql';

/** A file chosen for a multipart field. */
export interface FileRef {
  fileName: string;
  size: number;
  contentType: string;
  /** Where the file is on disk (desktop app); null in the browser, where it is kept in memory. */
  path: string | null;
}

/** A multipart field: text, or a file. */
export interface MultipartRow extends KeyValue {
  kind: 'text' | 'file';
  file: FileRef | null;
}
/** "inherit": use the auth of the folder or collection the saved request is in. */
export type AuthType = 'none' | 'inherit' | 'bearer' | 'basic' | 'apikey' | 'oauth2';

export type OAuthGrant = 'authorization_code' | 'client_credentials' | 'password' | 'device_code';

/** Where the service waits for the authorization code unless the settings say otherwise. */
export const DEFAULT_REDIRECT_URI = 'http://localhost:47689/callback';

export interface RequestAuth {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  /** API key: header or query parameter name, its value, and where it goes. */
  keyName: string;
  keyValue: string;
  keyIn: 'header' | 'query';
  /** OAuth 2.0 (username and password above are used by the password grant). */
  grantType: OAuthGrant;
  /** Authorization endpoint (authorization code) or device authorization endpoint (device code). */
  authUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  redirectUri: string;
  clientAuth: 'basic' | 'body';
  usePkce: boolean;
}

/**
 * Auth fields that hold secrets. Saved requests, folders and collections keep
 * them in the OS credential store (the service does this), and history keeps
 * none of them; a {{variable}} reference is not a secret and stays as typed.
 */
export const AUTH_SECRET_FIELDS = ['token', 'password', 'keyValue', 'clientSecret'] as const;

/** True when the text is only a {{variable}} reference. */
export const isVariableReference = (value: string) => /^\s*\{\{[^{}]+\}\}\s*$/.test(value);

/** The auth without its secrets (variable references are kept). */
export function withoutSecrets(auth: RequestAuth): RequestAuth {
  const next = { ...auth };
  for (const field of AUTH_SECRET_FIELDS) if (!isVariableReference(next[field])) next[field] = '';
  return next;
}

export interface RequestOptions {
  followRedirects: boolean;
  /** Most redirects followed (0-100). */
  maxRedirects: number;
  /** Keep the method and body on 301, 302 and 303 redirects instead of switching to GET. */
  followOriginalMethod: boolean;
  /** Keep the Authorization header on redirects to another host. */
  followAuthorizationHeader: boolean;
  /** Percent-encode characters such as { } | ^ in the path and query. */
  encodeUrl: boolean;
  /** HTTP/1.1 only, or HTTP/2 when the server supports it. */
  httpVersion: HttpVersion;
  timeoutSeconds: number;
  /** Accept any TLS certificate (self-signed, expired, wrong host). */
  insecure: boolean;
  /** TLS versions not used in the handshake. */
  tlsDisabledProtocols: HttpTlsProtocol[];
  /** OpenSSL cipher suite names in order of preference; empty: the defaults. */
  ciphers: string[];
}

export type HttpVersion = 'http1' | 'auto';

/** TLS versions, oldest first. */
export const TLS_PROTOCOLS: HttpTlsProtocol[] = ['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
/** Turned off unless a request allows them, as in Node and current browsers. */
export const DEFAULT_TLS_DISABLED: HttpTlsProtocol[] = ['TLSv1', 'TLSv1.1'];
export const DEFAULT_MAX_REDIRECTS = 10;

/** Settings of a new request. */
export const DEFAULT_REQUEST_OPTIONS: RequestOptions = {
  followRedirects: true,
  maxRedirects: DEFAULT_MAX_REDIRECTS,
  followOriginalMethod: false,
  followAuthorizationHeader: false,
  encodeUrl: true,
  httpVersion: 'http1',
  timeoutSeconds: 30,
  insecure: false,
  tlsDisabledProtocols: DEFAULT_TLS_DISABLED,
  ciphers: [],
};

/** Request settings from stored or imported data, with defaults for what is missing. */
export function createOptions(value: unknown): RequestOptions {
  const options = isObject(value) ? value : {};
  const timeout = Number(options.timeoutSeconds);
  const redirects = Number(options.maxRedirects);
  const disabled = Array.isArray(options.tlsDisabledProtocols)
    ? TLS_PROTOCOLS.filter((protocol) => (options.tlsDisabledProtocols as unknown[]).includes(protocol))
    : DEFAULT_TLS_DISABLED;
  return {
    followRedirects: options.followRedirects !== false,
    maxRedirects: Number.isFinite(redirects) ? Math.min(100, Math.max(0, Math.round(redirects))) : DEFAULT_MAX_REDIRECTS,
    followOriginalMethod: options.followOriginalMethod === true,
    followAuthorizationHeader: options.followAuthorizationHeader === true,
    encodeUrl: options.encodeUrl !== false,
    httpVersion: options.httpVersion === 'auto' ? 'auto' : 'http1',
    timeoutSeconds: Number.isFinite(timeout) ? Math.min(600, Math.max(1, Math.round(timeout))) : 30,
    insecure: options.insecure === true,
    tlsDisabledProtocols: disabled.length === TLS_PROTOCOLS.length ? DEFAULT_TLS_DISABLED : disabled,
    ciphers: Array.isArray(options.ciphers)
      ? options.ciphers.filter((cipher): cipher is string => typeof cipher === 'string' && cipher.trim() !== '').map((cipher) => cipher.trim())
      : [],
  };
}

/** Whether the TLS versions differ from the defaults. */
export const customTls = (disabled: HttpTlsProtocol[]) =>
  disabled.length !== DEFAULT_TLS_DISABLED.length || DEFAULT_TLS_DISABLED.some((protocol) => !disabled.includes(protocol));

/** A request as edited in a tab. */
export interface HttpRequestDraft {
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  bodyMode: BodyMode;
  body: string;
  /** Query and variables of the GraphQL body mode. */
  graphql: GraphqlDraft;
  form: KeyValue[];
  multipart: MultipartRow[];
  auth: RequestAuth;
  options: RequestOptions;
  /** Checks run on each response. */
  tests: TestRow[];
  /** Values saved into variables from each response. */
  extracts: ExtractRow[];
  /** JavaScript run before the request is sent (after the collection's and folders'). */
  preRequestScript: string;
}

export const newId = () => crypto.randomUUID();

/** HEAD requests carry no body; GET may (some APIs, such as Elasticsearch, use one). */
export function bodyAllowed(method: HttpMethod): boolean {
  return method !== 'HEAD';
}

export const keyValue = (name = '', value = '', enabled = true): KeyValue => ({ id: newId(), name, value, enabled });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback);

function rows(value: unknown): KeyValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((row) => ({
    id: text(row.id) || newId(),
    name: text(row.name),
    value: text(row.value),
    enabled: row.enabled !== false,
  }));
}

export const multipartRow = (name = '', value = '', file: FileRef | null = null): MultipartRow => ({
  ...keyValue(name, value),
  kind: file ? 'file' : 'text',
  file,
});

/** Fields taken along when the body changes between form and multipart and the other table is empty (files stay behind). */
export function carriedFields(draft: HttpRequestDraft, bodyMode: BodyMode): Partial<Pick<HttpRequestDraft, 'form' | 'multipart'>> {
  if (draft.bodyMode === 'multipart' && bodyMode === 'form' && !draft.form.length) {
    return { form: draft.multipart.filter((row) => row.kind === 'text').map(({ name, value, enabled }) => ({ ...keyValue(name, value), enabled })) };
  }
  if (draft.bodyMode === 'form' && bodyMode === 'multipart' && !draft.multipart.length) {
    return { multipart: draft.form.map(({ name, value, enabled }) => ({ ...multipartRow(name, value), enabled })) };
  }
  return {};
}

function multipartRows(value: unknown): MultipartRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((row) => {
    const file = isObject(row.file) ? row.file : null;
    return {
      id: text(row.id) || newId(),
      name: text(row.name),
      value: text(row.value),
      enabled: row.enabled !== false,
      kind: row.kind === 'file' ? 'file' : 'text',
      file: file
        ? {
            fileName: text(file.fileName) || 'file',
            size: Number(file.size) || 0,
            contentType: text(file.contentType),
            path: typeof file.path === 'string' && file.path ? file.path : null,
          }
        : null,
    };
  });
}

/** A request with every field filled (also repairs stored or older drafts). */
export const NO_AUTH: RequestAuth = {
  type: 'none',
  token: '',
  username: '',
  password: '',
  keyName: '',
  keyValue: '',
  keyIn: 'header',
  grantType: 'authorization_code',
  authUrl: '',
  tokenUrl: '',
  clientId: '',
  clientSecret: '',
  scope: '',
  redirectUri: DEFAULT_REDIRECT_URI,
  clientAuth: 'basic',
  usePkce: true,
};

/** Auth from stored JSON (a request's, a folder's or a collection's). */
export function createAuth(value: unknown): RequestAuth {
  const auth = isObject(value) ? value : {};
  return {
    type: (['none', 'inherit', 'bearer', 'basic', 'apikey', 'oauth2'] as const).find((type) => type === auth.type) ?? 'none',
    token: text(auth.token),
    username: text(auth.username),
    password: text(auth.password),
    keyName: text(auth.keyName),
    keyValue: text(auth.keyValue),
    keyIn: auth.keyIn === 'query' ? 'query' : 'header',
    grantType:
      (['authorization_code', 'client_credentials', 'password', 'device_code'] as const).find((grant) => grant === auth.grantType) ??
      'authorization_code',
    authUrl: text(auth.authUrl),
    tokenUrl: text(auth.tokenUrl),
    clientId: text(auth.clientId),
    clientSecret: text(auth.clientSecret),
    scope: text(auth.scope),
    redirectUri: typeof auth.redirectUri === 'string' ? auth.redirectUri : DEFAULT_REDIRECT_URI,
    clientAuth: auth.clientAuth === 'body' ? 'body' : 'basic',
    usePkce: auth.usePkce !== false,
  };
}

/** The request with "inherit" auth replaced by the folder's or collection's (none when there is none). */
export function withInheritedAuth(draft: HttpRequestDraft, inherited: RequestAuth | null): HttpRequestDraft {
  if (draft.auth.type !== 'inherit') return draft;
  return { ...draft, auth: inherited && inherited.type !== 'inherit' ? inherited : NO_AUTH };
}

export const GRANT_LABELS: Record<OAuthGrant, string> = {
  authorization_code: 'Authorization code',
  client_credentials: 'Client credentials',
  password: 'Password',
  device_code: 'Device code',
};

/** One line on what auth is in effect: "Bearer token", "Basic auth (ada)", "No auth". */
export function describeAuth(auth: RequestAuth | null): string {
  if (!auth || auth.type === 'none' || auth.type === 'inherit') return 'No auth';
  if (auth.type === 'bearer') return 'Bearer token';
  if (auth.type === 'oauth2') return `OAuth 2.0 (${GRANT_LABELS[auth.grantType].toLowerCase()})`;
  if (auth.type === 'apikey') return auth.keyName ? `API key (${auth.keyName} ${auth.keyIn === 'query' ? 'parameter' : 'header'})` : 'API key';
  return auth.username ? `Basic auth (${auth.username})` : 'Basic auth';
}

/** Variables worth saving (rows with a name or value). */
export const filledVariables = (variables: HttpEnvironmentVariable[]) =>
  variables.filter((variable) => variable.name.trim() || variable.value);

export function createRequest(partial: unknown = {}): HttpRequestDraft {
  const draft = isObject(partial) ? partial : {};
  const method = HTTP_METHODS.includes(draft.method as HttpMethod) ? (draft.method as HttpMethod) : 'GET';
  const bodyMode = (['none', 'json', 'text', 'form', 'multipart', 'graphql'] as const).find((mode) => mode === draft.bodyMode) ?? 'none';
  return {
    method,
    url: text(draft.url),
    params: rows(draft.params),
    headers: rows(draft.headers),
    bodyMode,
    body: text(draft.body),
    graphql: createGraphql(draft.graphql),
    form: rows(draft.form),
    multipart: multipartRows(draft.multipart),
    auth: createAuth(draft.auth),
    options: createOptions(draft.options),
    tests: createTests(draft.tests),
    extracts: createExtracts(draft.extracts),
    preRequestScript: text(draft.preRequestScript),
  };
}

// ---------------------------------------------------------------------------
// Variables ({{name}})
// ---------------------------------------------------------------------------

/** Values of the active environment's enabled variables, by name. */
export type Variables = Record<string, string>;

/** The enabled, named variables of an environment (later ones win). */
export function variablesOf(environment: { variables: Array<{ name: string; value: string; enabled: boolean }> } | null | undefined): Variables {
  const variables: Variables = {};
  for (const variable of environment?.variables ?? []) {
    if (variable.enabled && variable.name.trim()) variables[variable.name.trim()] = variable.value;
  }
  return variables;
}

/** How deep variables may use other variables in their values. */
const NESTING_LIMIT = 5;

const VARIABLE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

/**
 * Replaces {{name}} with the variable's value, which may use other variables
 * ({{base}}/v1); unknown names stay as they are, and so do the built-in ones ({{$guid}}), so a preview does not keep changing.
 */
export function resolveVariables(text: string, variables: Variables): string {
  if (!text.includes('{{')) return text;
  let resolved = text;
  // Limited, since variables can refer to each other in a circle.
  for (let depth = 0; depth < NESTING_LIMIT && resolved.includes('{{'); depth += 1) {
    const next = resolved.replace(VARIABLE, (match, name: string) => (Object.prototype.hasOwnProperty.call(variables, name) ? variables[name] : match));
    if (next === resolved) break;
    resolved = next;
  }
  return resolved;
}

/** The text as sent: its variables, then the built-in ones, which get new values on every call. */
export const fillVariables = (text: string, variables: Variables): string => fillGenerated(resolveVariables(text, variables));

/** Names of the {{variables}} a text uses, in order of first use. */
export function variableNames(text: string): string[] {
  return [...new Set([...text.matchAll(VARIABLE)].map((match) => match[1]))];
}

/** Variables the request uses that neither the environment defines nor the app generates. */
export function unresolvedVariables(draft: HttpRequestDraft, variables: Variables): string[] {
  const texts = [
    draft.url,
    ...draft.headers.filter((row) => row.enabled).flatMap((row) => [row.name, row.value]),
    ...(bodyAllowed(draft.method) && draft.bodyMode !== 'none'
      ? draft.bodyMode === 'form'
        ? draft.form.filter((row) => row.enabled).flatMap((row) => [row.name, row.value])
        : draft.bodyMode === 'multipart'
          ? draft.multipart.filter((row) => row.enabled).flatMap((row) => (row.kind === 'file' ? [row.name] : [row.name, row.value]))
          : draft.bodyMode === 'graphql'
            ? [draft.graphql.query, draft.graphql.variables]
            : [draft.body]
      : []),
    ...(draft.auth.type === 'bearer' ? [draft.auth.token] : []),
    ...(draft.auth.type === 'basic' ? [draft.auth.username, draft.auth.password] : []),
    ...(draft.auth.type === 'apikey' ? [draft.auth.keyName, draft.auth.keyValue] : []),
    ...(draft.auth.type === 'oauth2' ? oauthTexts(draft.auth) : []),
  ];
  // Names left after filling in: those of the text and of the values it uses.
  return [...new Set(texts.flatMap((text) => variableNames(resolveVariables(text, variables))))].filter(
    (name) => !Object.prototype.hasOwnProperty.call(variables, name) && !generatedVariable(name),
  );
}

/** OAuth settings that can hold {{variables}}. */
const OAUTH_TEXT_FIELDS = ['authUrl', 'tokenUrl', 'clientId', 'clientSecret', 'scope', 'redirectUri', 'username', 'password'] as const;

function oauthTexts(auth: RequestAuth): string[] {
  return OAUTH_TEXT_FIELDS.filter((field) => auth.grantType === 'password' || (field !== 'username' && field !== 'password')).map(
    (field) => auth[field],
  );
}

function resolveOAuth(auth: RequestAuth, resolve: (text: string) => string): Partial<RequestAuth> {
  return Object.fromEntries(OAUTH_TEXT_FIELDS.filter((field) => field !== 'username' && field !== 'password').map((field) => [field, resolve(auth[field])]));
}

/** OAuth settings for the service (variables already filled in). */
export function oauthConfig(auth: RequestAuth, insecure = false): HttpOAuthConfig {
  return {
    grantType: auth.grantType,
    tokenUrl: withScheme(auth.tokenUrl.trim()),
    clientId: auth.clientId.trim(),
    ...(auth.clientSecret ? { clientSecret: auth.clientSecret } : {}),
    ...(auth.scope.trim() ? { scope: auth.scope.trim() } : {}),
    clientAuth: auth.clientAuth,
    ...(auth.grantType === 'authorization_code'
      ? { authUrl: withScheme(auth.authUrl.trim()), redirectUri: auth.redirectUri.trim() || DEFAULT_REDIRECT_URI, usePkce: auth.usePkce }
      : {}),
    ...(auth.grantType === 'device_code' ? { authUrl: withScheme(auth.authUrl.trim()) } : {}),
    ...(auth.grantType === 'password' ? { username: auth.username, password: auth.password } : {}),
    ...(insecure ? { insecure: true } : {}),
  };
}

/** The request with every {{variable}} replaced; `fill` says how. */
export function applyVariables(draft: HttpRequestDraft, variables: Variables, fill = resolveVariables): HttpRequestDraft {
  const resolve = (text: string) => fill(text, variables);
  const resolveRows = (rows: KeyValue[]) => rows.map((row) => ({ ...row, name: resolve(row.name), value: resolve(row.value) }));
  return {
    ...draft,
    url: resolve(draft.url),
    params: resolveRows(draft.params),
    headers: resolveRows(draft.headers),
    body: resolve(draft.body),
    graphql: { query: resolve(draft.graphql.query), variables: resolve(draft.graphql.variables) },
    form: resolveRows(draft.form),
    multipart: draft.multipart.map((row) => ({ ...row, name: resolve(row.name), value: resolve(row.value) })),
    auth: {
      ...draft.auth,
      token: resolve(draft.auth.token),
      username: resolve(draft.auth.username),
      password: resolve(draft.auth.password),
      keyName: resolve(draft.auth.keyName),
      keyValue: resolve(draft.auth.keyValue),
      ...resolveOAuth(draft.auth, resolve),
    },
  };
}

// ---------------------------------------------------------------------------
// URL and query parameters
// ---------------------------------------------------------------------------

/** The URL in parts: address, query (without "?") and fragment (with "#"). */
export function splitUrl(url: string): { base: string; query: string; hash: string } {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const rest = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  return queryAt === -1
    ? { base: rest, query: '', hash }
    : { base: rest.slice(0, queryAt), query: rest.slice(queryAt + 1), hash };
}

const decode = (part: string) => {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '));
  } catch {
    return part;
  }
};

/**
 * The params table after the URL was edited: the URL's parameters, in order,
 * keeping the ids of rows that did not change, plus the disabled rows (which
 * the URL does not show).
 */
export function paramsFromUrl(url: string, previous: KeyValue[]): KeyValue[] {
  const { query } = splitUrl(url);
  const enabled = previous.filter((row) => row.enabled);
  const parsed = query
    .split('&')
    .filter(Boolean)
    .map((pair, index) => {
      const equals = pair.indexOf('=');
      const name = decode(equals === -1 ? pair : pair.slice(0, equals));
      const value = equals === -1 ? '' : decode(pair.slice(equals + 1));
      const same = enabled[index];
      return same && same.name === name && same.value === value ? same : { ...keyValue(name, value), id: same?.id ?? newId() };
    });
  return [...parsed, ...previous.filter((row) => !row.enabled)];
}

/** URL-encodes text but keeps {{variables}} as they are. */
const encodeKeepingVariables = (text: string) =>
  text
    .split(/(\{\{[^{}]*\}\})/)
    .map((part, index) => (index % 2 ? part : encodeURIComponent(part)))
    .join('');

/** The URL after the params table was edited (enabled rows with a name). */
export function urlWithParams(url: string, params: KeyValue[]): string {
  const { base, hash } = splitUrl(url);
  const query = params
    .filter((row) => row.enabled && row.name)
    .map((row) =>
      row.value
        ? `${encodeKeepingVariables(row.name)}=${encodeKeepingVariables(row.value)}`
        : encodeKeepingVariables(row.name),
    )
    .join('&');
  return `${base}${query ? `?${query}` : ''}${hash}`;
}

/** Adds http:// when the address has no scheme ("localhost:3000/api"). */
export function withScheme(url: string): string {
  const trimmed = url.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** Short name for a tab: host and path without the scheme and query. */
export function urlLabel(url: string): string {
  const { base } = splitUrl(url.trim());
  return base.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/$/, '');
}

// ---------------------------------------------------------------------------
// Building the request
// ---------------------------------------------------------------------------

const CONTENT_TYPES: Record<Exclude<BodyMode, 'none' | 'multipart'>, string> = {
  json: 'application/json',
  graphql: 'application/json',
  text: 'text/plain',
  form: 'application/x-www-form-urlencoded',
};


function base64(value: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Request body as text (null when there is none or the method takes none). */
export function requestBody(draft: HttpRequestDraft): string | null {
  if (!bodyAllowed(draft.method) || draft.bodyMode === 'none' || draft.bodyMode === 'multipart') return null;
  if (draft.bodyMode === 'form') {
    const form = new URLSearchParams();
    for (const row of draft.form) if (row.enabled && row.name) form.append(row.name, row.value);
    return form.toString();
  }
  if (draft.bodyMode === 'graphql') return graphqlBody(draft.graphql);
  return draft.body;
}

/**
 * Headers as sent: the enabled rows, then Authorization and Content-Type
 * from the Auth and Body settings unless a row already sets them.
 */
export function requestHeaders(draft: HttpRequestDraft): HttpHeader[] {
  const headers = draft.headers
    .filter((row) => row.enabled && row.name.trim())
    .map((row) => ({ name: row.name.trim(), value: row.value }));
  const has = (name: string) => headers.some((header) => header.name.toLowerCase() === name);

  if (!has('authorization')) {
    if (draft.auth.type === 'bearer' && draft.auth.token) {
      headers.push({ name: 'Authorization', value: `Bearer ${draft.auth.token}` });
    } else if (draft.auth.type === 'basic' && (draft.auth.username || draft.auth.password)) {
      headers.push({ name: 'Authorization', value: `Basic ${base64(`${draft.auth.username}:${draft.auth.password}`)}` });
    }
  }
  const apiKey = draft.auth.type === 'apikey' && draft.auth.keyIn === 'header' ? draft.auth.keyName.trim() : '';
  if (apiKey && !has(apiKey.toLowerCase())) headers.push({ name: apiKey, value: draft.auth.keyValue });
  if (requestBody(draft) !== null && draft.bodyMode !== 'none' && draft.bodyMode !== 'multipart' && !has('content-type')) {
    headers.push({ name: 'Content-Type', value: CONTENT_TYPES[draft.bodyMode] });
  }
  return headers;
}

/** Multipart fields to send (enabled, named); files without a path need their content (by row id). */
export function multipartParts(draft: HttpRequestDraft, contents: Record<string, string> = {}): HttpMultipartPart[] | null {
  if (!bodyAllowed(draft.method) || draft.bodyMode !== 'multipart') return null;
  return draft.multipart
    .filter((row) => row.enabled && row.name.trim())
    .map((row) => {
      if (row.kind !== 'file') return { name: row.name, value: row.value };
      const file = row.file;
      if (!file) return { name: row.name, value: '' };
      return {
        name: row.name,
        file: {
          fileName: file.fileName,
          ...(file.contentType ? { contentType: file.contentType } : {}),
          ...(file.path ? { path: file.path } : {}),
          ...(row.id in contents ? { contentBase64: contents[row.id] } : {}),
        },
      };
    });
}

/** File fields that are sent from memory (no path); their content must be read before sending. */
export const filesInMemory = (draft: HttpRequestDraft) =>
  bodyAllowed(draft.method) && draft.bodyMode === 'multipart'
    ? draft.multipart.filter((row) => row.enabled && row.name.trim() && row.kind === 'file' && row.file && !row.file.path)
    : [];

/** The URL with the API key query parameter added (unless the URL already has one of that name). */
function withApiKeyParam(url: string, auth: RequestAuth): string {
  const name = auth.keyName.trim();
  if (auth.type !== 'apikey' || auth.keyIn !== 'query' || !name) return url;
  const { base, query, hash } = splitUrl(url);
  const has = query.split('&').some((pair) => {
    const key = pair.split('=')[0];
    try {
      return decodeURIComponent(key.replace(/\+/g, ' ')) === name;
    } catch {
      return key === name;
    }
  });
  if (has) return url;
  const param = `${encodeURIComponent(name)}=${encodeURIComponent(auth.keyValue)}`;
  return `${base}?${query ? `${query}&` : ''}${param}${hash}`;
}

/**
 * The request for the service, with the variables filled in. `fileContents`
 * holds base64 content of files chosen in the browser, by row id.
 */
export function toSendRequest(
  source: HttpRequestDraft,
  variables: Variables = {},
  inheritedAuth: RequestAuth | null = null,
  fileContents: Record<string, string> = {},
  oauthOwner: string | null = null,
): HttpSendRequest {
  const draft = applyVariables(withInheritedAuth(source, inheritedAuth), variables, fillVariables);
  const oauth =
    draft.auth.type === 'oauth2' && oauthOwner ? { owner: oauthOwner, config: oauthConfig(draft.auth, draft.options.insecure) } : null;
  const multipart = multipartParts(draft, fileContents);
  return {
    method: draft.method,
    url: withApiKeyParam(withScheme(draft.url), draft.auth),
    headers: requestHeaders(draft),
    body: requestBody(draft),
    timeoutMs: draft.options.timeoutSeconds * 1000,
    followRedirects: draft.options.followRedirects,
    ...sendOptions(draft.options),
    ...(multipart ? { multipart } : {}),
    ...(draft.options.insecure ? { insecure: true } : {}),
    ...(oauth ? { oauth } : {}),
  };
}

/** The settings the service is told about (only those that differ from its defaults). */
export function sendOptions(options: RequestOptions): Partial<HttpSendRequest> {
  return {
    ...(options.followRedirects && options.maxRedirects !== DEFAULT_MAX_REDIRECTS ? { maxRedirects: options.maxRedirects } : {}),
    ...(options.followRedirects && options.followOriginalMethod ? { followOriginalMethod: true } : {}),
    ...(options.followRedirects && options.followAuthorizationHeader ? { followAuthorizationHeader: true } : {}),
    ...(options.encodeUrl ? { encodeUrl: true } : {}),
    ...(options.httpVersion === 'auto' ? { http2: true } : {}),
    ...(customTls(options.tlsDisabledProtocols) ? { tlsDisabledProtocols: options.tlsDisabledProtocols } : {}),
    ...(options.ciphers.length ? { ciphers: options.ciphers } : {}),
  };
}

/** cURL flags for the request's settings. */
function curlOptions(options: RequestOptions): string[] {
  const parts: string[] = [];
  if (options.followRedirects) {
    parts.push(options.followAuthorizationHeader ? '--location-trusted' : '-L');
    // Only a limit chosen in the request (curl's own is 50).
    if (options.maxRedirects !== DEFAULT_MAX_REDIRECTS) parts.push('--max-redirs', String(options.maxRedirects));
    if (options.followOriginalMethod) parts.push('--post301', '--post302', '--post303');
  }
  if (options.httpVersion === 'auto') parts.push('--http2');
  if (options.insecure) parts.push('-k');
  if (customTls(options.tlsDisabledProtocols)) {
    const enabled = TLS_PROTOCOLS.filter((protocol) => !options.tlsDisabledProtocols.includes(protocol));
    const flag = (protocol: HttpTlsProtocol) => protocol.replace('TLSv1', '1').replace(/^1$/, '1.0');
    if (enabled.length) parts.push(`--tlsv${flag(enabled[0])}`, '--tls-max', flag(enabled[enabled.length - 1]));
  }
  if (options.ciphers.length) {
    const tls13 = options.ciphers.filter((cipher) => cipher.startsWith('TLS_'));
    const older = options.ciphers.filter((cipher) => !cipher.startsWith('TLS_'));
    if (older.length) parts.push('--ciphers', older.join(':'));
    if (tls13.length) parts.push('--tls13-ciphers', tls13.join(':'));
  }
  return parts;
}

/** The request as a cURL command (POSIX shell quoting). */
export function toCurl(draft: HttpRequestDraft, variables: Variables = {}, inheritedAuth: RequestAuth | null = null): string {
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const request = toSendRequest(draft, variables, inheritedAuth);
  const parts = ['curl'];
  // curl turns requests with data into POST unless the method is given.
  const hasBody = (request.body !== null && request.body !== undefined) || Boolean(request.multipart?.length);
  if (request.method !== 'GET' || hasBody) parts.push('-X', request.method);
  parts.push(quote(request.url));
  for (const header of request.headers) parts.push('-H', quote(`${header.name}: ${header.value}`));
  // The OAuth token stays in the app: the command gets a placeholder.
  if (withInheritedAuth(draft, inheritedAuth).auth.type === 'oauth2' && !request.headers.some((header) => header.name.toLowerCase() === 'authorization')) {
    parts.push('-H', quote('Authorization: Bearer <access token>'));
  }
  if (request.body !== null && request.body !== undefined) parts.push('--data-raw', quote(request.body));
  for (const part of request.multipart ?? []) {
    if (!part.file) parts.push('--form-string', quote(`${part.name}=${part.value ?? ''}`));
    else {
      const type = part.file.contentType ? `;type=${part.file.contentType}` : '';
      parts.push('-F', quote(`${part.name}=@${part.file.path ?? part.file.fileName}${type}`));
    }
  }
  parts.push(...curlOptions(draft.options));
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Showing the response
// ---------------------------------------------------------------------------

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

const isJsonType = (contentType: string | null) => Boolean(contentType && /[/+]json\b/i.test(contentType));

/** Body for display: JSON is indented; `language` picks the highlighting. */
export function prettyBody(response: Pick<HttpSendResponse, 'body' | 'bodyEncoding' | 'contentType'>): {
  text: string;
  language: 'json' | 'text';
} {
  if (response.bodyEncoding !== 'text') return { text: response.body, language: 'text' };
  const trimmed = response.body.trimStart();
  if (isJsonType(response.contentType) || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { text: JSON.stringify(JSON.parse(response.body), null, 2), language: 'json' };
    } catch {
      // Not valid JSON: shown as it is.
    }
  }
  return { text: response.body, language: 'text' };
}
