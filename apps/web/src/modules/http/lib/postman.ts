import type { HttpImportItem, HttpMethod } from '@tiger-developer-platform/contracts';

import { readPostmanEvents } from './postman-tests.ts';
import {
  createOptions,
  createRequest,
  DEFAULT_REQUEST_OPTIONS,
  HTTP_METHODS,
  keyValue,
  multipartRow,
  DEFAULT_REDIRECT_URI,
  NO_AUTH,
  paramsFromUrl,
  type HttpRequestDraft,
  type KeyValue,
  type OAuthGrant,
  type RequestAuth,
  type RequestOptions,
} from '@tiger-developer-platform/http-engine/request';
import { fromPostmanTls } from './postman-tls.ts';

/** A variable read from a Postman file. */
export interface ImportedVariable {
  name: string;
  value: string;
  enabled: boolean;
  secret: boolean;
}

export type PostmanImport =
  | {
      kind: 'collection';
      name: string;
      items: HttpImportItem[];
      /** Collection variables. */
      variables: ImportedVariable[];
      /** Auth of the collection (requests inherit it). */
      auth: RequestAuth | null;
      /** Pre-request script of the collection. */
      script: string;
      requests: number;
      folders: number;
      warnings: string[];
    }
  | {
      kind: 'environment';
      name: string;
      variables: ImportedVariable[];
      /** Postman's globals rather than an environment. */
      globals?: true;
      warnings: string[];
    };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';

const INHERIT: RequestAuth = { ...NO_AUTH, type: 'inherit' };

/** Request settings from a Postman item's protocolProfileBehavior. */
export function readBehavior(value: unknown, options: RequestOptions): RequestOptions {
  if (!isObject(value)) return options;
  const redirects = Number(value.maxRedirects);
  const ciphers = list(value.tlsCipherSelection).filter((cipher): cipher is string => typeof cipher === 'string');
  return createOptions({
    ...options,
    ...(value.followRedirects === false ? { followRedirects: false } : {}),
    ...(value.strictSSL === false ? { insecure: true } : {}),
    ...(value.followOriginalHttpMethod === true ? { followOriginalMethod: true } : {}),
    ...(value.followAuthorizationHeader === true ? { followAuthorizationHeader: true } : {}),
    ...(value.disableUrlEncoding === true ? { encodeUrl: false } : {}),
    ...(Number.isFinite(redirects) && value.maxRedirects !== undefined ? { maxRedirects: redirects } : {}),
    // Postman's HTTP/2 needs a server that has it; Auto falls back to HTTP/1.1 as here.
    ...(value.protocolVersion === 'auto' || value.protocolVersion === 'http2' ? { httpVersion: 'auto' } : {}),
    ...(Array.isArray(value.tlsDisabledProtocols) ? { tlsDisabledProtocols: fromPostmanTls(value.tlsDisabledProtocols) } : {}),
    ...(ciphers.length ? { ciphers } : {}),
  });
}

/** Variables of a collection, folder, environment or globals export; older files name them by id. */
const readVariables = (value: unknown): ImportedVariable[] =>
  list(value)
    .filter(isObject)
    .map((row) => ({
      name: (str(row.key) || str(row.id)).replace(/[{}\r\n]/g, '').trim(),
      value: typeof row.value === 'object' && row.value !== null ? JSON.stringify(row.value) : str(row.value),
      enabled: row.enabled !== false && row.disabled !== true,
      secret: row.type === 'secret',
    }))
    .filter((variable) => variable.name);

/** The address with Postman's path variables (/users/:id) written in; one without a value becomes {{id}}. */
function withPathVariables(url: string, variables: ImportedVariable[]): string {
  const [, base, rest] = /^([^?#]*)(.*)$/s.exec(url)!;
  const values = new Map(variables.map((variable) => [variable.name, variable.value]));
  return base.replace(/\/:([^/:{}]+)/g, (match, name: string) => (values.has(name) ? `/${values.get(name) || `{{${name}}}`}` : match)) + rest;
}

/** Reads a Postman collection (v2.0 / v2.1) or environment export. Throws when it is neither. */
export function parsePostman(text: string): PostmanImport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!isObject(data)) throw new Error('The file is not a Postman export.');

  // Environment or globals export.
  const globals = data._postman_variable_scope === 'globals';
  if (Array.isArray(data.values) && (globals || data._postman_variable_scope === 'environment' || typeof data.name === 'string')) {
    return {
      kind: 'environment',
      name: str(data.name).trim() || (globals ? 'Postman globals' : 'Imported environment'),
      variables: readVariables(data.values),
      ...(globals ? { globals } : {}),
      warnings: [],
    };
  }

  if (Array.isArray(data.requests) && !Array.isArray(data.item)) {
    throw new Error('Postman v1 collections are not supported. Export the collection again as Collection v2.1.');
  }
  if (!isObject(data.info) || !Array.isArray(data.item)) throw new Error('The file is not a Postman collection or environment.');

  const warnings = new Set<string>();
  let requests = 0;
  let folders = 0;
  let scripts = 0;

  /** Postman "auth" → our auth. null: inherit from the parent. */
  const readAuth = (auth: unknown, where: string): RequestAuth | null => {
    if (!isObject(auth)) return null;
    const type = str(auth.type);
    if (type === 'inherit') return null;
    // v2.1: [{ key, value }], v2.0: { key: value }.
    const settings = (value: unknown): Record<string, string> => {
      if (Array.isArray(value)) {
        return Object.fromEntries(value.filter(isObject).map((row) => [str(row.key), str(row.value)]));
      }
      return isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, str(item)])) : {};
    };
    const values = settings(auth[type]);
    if (type === 'noauth' || type === '') return NO_AUTH;
    if (type === 'bearer') return { ...NO_AUTH, type: 'bearer', token: values.token ?? '' };
    if (type === 'basic') return { ...NO_AUTH, type: 'basic', username: values.username ?? '', password: values.password ?? '' };
    if (type === 'apikey') {
      return {
        ...NO_AUTH,
        type: 'apikey',
        keyName: values.key ?? '',
        keyValue: values.value ?? '',
        keyIn: values.in === 'query' ? 'query' : 'header',
      };
    }
    if (type === 'oauth2') {
      const grants: Record<string, OAuthGrant> = {
        authorization_code: 'authorization_code',
        authorization_code_with_pkce: 'authorization_code',
        client_credentials: 'client_credentials',
        password_credentials: 'password',
        // Written by this app's export; Postman itself has no device code grant.
        device_code: 'device_code',
      };
      const grant = grants[values.grant_type ?? 'authorization_code'];
      if (!grant) warnings.add(`The ${values.grant_type} OAuth 2.0 grant is not supported (${where}); the authorization code is used.`);
      if (values.accessToken) warnings.add(`OAuth 2.0 tokens were left out (${where}); get a new one in the Auth settings.`);
      return {
        ...NO_AUTH,
        type: 'oauth2',
        grantType: grant ?? 'authorization_code',
        authUrl: values.authUrl ?? '',
        tokenUrl: values.accessTokenUrl ?? '',
        clientId: values.clientId ?? '',
        clientSecret: values.clientSecret ?? '',
        scope: values.scope ?? '',
        redirectUri: values.redirect_uri || DEFAULT_REDIRECT_URI,
        clientAuth: values.client_authentication === 'body' ? 'body' : 'basic',
        // Postman only uses PKCE when asked to; most providers accept it either way.
        usePkce: true,
        username: values.username ?? '',
        password: values.password ?? '',
      };
    }
    warnings.add(`${type} auth is not supported (${where}); it was left out.`);
    return NO_AUTH;
  };

  const readRows = (value: unknown): KeyValue[] =>
    list(value)
      .filter(isObject)
      .filter((row) => str(row.key) || str(row.value))
      .map((row) => keyValue(str(row.key), str(row.value), row.disabled !== true));

  const readUrl = (value: unknown): { url: string; disabledQuery: KeyValue[] } => {
    if (typeof value === 'string') return { url: value, disabledQuery: [] };
    if (!isObject(value)) return { url: '', disabledQuery: [] };
    const disabledQuery = readRows(value.query).filter((row) => !row.enabled);
    const pathVariables = readVariables(value.variable);
    if (typeof value.raw === 'string') return { url: withPathVariables(value.raw, pathVariables), disabledQuery };
    const host = Array.isArray(value.host) ? value.host.map(str).join('.') : str(value.host);
    const path = Array.isArray(value.path) ? value.path.map(str).join('/') : str(value.path);
    const query = readRows(value.query)
      .filter((row) => row.enabled)
      .map((row) => `${row.name}=${row.value}`)
      .join('&');
    const protocol = str(value.protocol);
    const port = str(value.port);
    const url = `${protocol ? `${protocol}://` : ''}${host}${port ? `:${port}` : ''}${path ? `/${path.replace(/^\//, '')}` : ''}${query ? `?${query}` : ''}`;
    return { url: withPathVariables(url, pathVariables), disabledQuery };
  };

  const readRequest = (value: unknown, name: string): HttpRequestDraft => {
    const request: Json = typeof value === 'string' ? { url: value } : isObject(value) ? value : {};
    const method = str(request.method).toUpperCase() || 'GET';
    if (!HTTP_METHODS.includes(method as HttpMethod)) warnings.add(`The ${method} method is not supported; GET is used ("${name}").`);
    const { url, disabledQuery } = readUrl(request.url);
    const headers =
      typeof request.header === 'string'
        ? request.header
            .split('\n')
            .map((line) => line.split(':'))
            .filter(([key]) => key.trim())
            .map(([key, ...rest]) => keyValue(key.trim(), rest.join(':').trim()))
        : readRows(request.header);
    const draft: Partial<HttpRequestDraft> = {
      method: HTTP_METHODS.includes(method as HttpMethod) ? (method as HttpMethod) : 'GET',
      url,
      params: [...paramsFromUrl(url, []), ...disabledQuery],
      headers,
      options: { ...DEFAULT_REQUEST_OPTIONS },
    };

    // Auth: requests without one inherit it.
    draft.auth = readAuth(request.auth, `"${name}"`) ?? INHERIT;

    // Body.
    const body = isObject(request.body) ? request.body : null;
    const contentType = headers.find((row) => row.name.toLowerCase() === 'content-type')?.value.toLowerCase() ?? '';
    const dropContentType = () => {
      draft.headers = (draft.headers ?? []).filter((row) => row.name.toLowerCase() !== 'content-type');
    };
    if (body && body.disabled !== true) {
      const mode = str(body.mode);
      if (mode === 'raw') {
        const options = isObject(body.options) && isObject(body.options.raw) ? body.options.raw : {};
        const raw = str(body.raw);
        const json = str(options.language) === 'json' || contentType.includes('json');
        draft.bodyMode = raw ? (json ? 'json' : 'text') : 'none';
        draft.body = raw;
        if (json && contentType === 'application/json') dropContentType();
      } else if (mode === 'urlencoded') {
        draft.bodyMode = 'form';
        draft.form = readRows(body.urlencoded);
        dropContentType();
      } else if (mode === 'formdata') {
        draft.bodyMode = 'multipart';
        draft.multipart = list(body.formdata)
          .filter(isObject)
          .filter((row) => str(row.key))
          .map((row) => {
            if (row.type !== 'file') {
              return { ...multipartRow(str(row.key), str(row.value)), enabled: row.disabled !== true };
            }
            const src = Array.isArray(row.src) ? str(row.src[0]) : str(row.src);
            if (!src) warnings.add(`Choose the files again for "${name}" (the export has no file path).`);
            const fileName = src.split(/[\\/]/).pop() || 'file';
            return {
              ...multipartRow(str(row.key), '', src ? { fileName, size: 0, contentType: str(row.contentType), path: src } : null),
              kind: 'file' as const,
              enabled: row.disabled !== true,
            };
          });
        dropContentType();
      } else if (mode === 'graphql' && isObject(body.graphql)) {
        draft.bodyMode = 'graphql';
        draft.graphql = { query: str(body.graphql.query), variables: str(body.graphql.variables) };
      } else if (mode === 'file') {
        warnings.add(`File bodies were left out ("${name}").`);
      }
    }
    return createRequest(draft);
  };


  const variables = readVariables(data.variable);

  const readItems = (items: unknown[]): HttpImportItem[] =>
    items.filter(isObject).map((item) => {
      // Folders have no variables of their own here: the collection gets them.
      for (const variable of readVariables(item.variable)) if (!variables.some((row) => row.name === variable.name)) variables.push(variable);
      const name = str(item.name).trim().slice(0, 200) || 'Untitled';
      const events = readPostmanEvents(item.event);
      if (events.otherScripts) warnings.add('Test scripts were left out (checks are set in each request\'s Tests tab).');
      if (events.preRequest) scripts += 1;
      if (Array.isArray(item.item)) {
        folders += 1;
        const own = readAuth(item.auth, `folder "${name}"`);
        const auth = own;
        return {
          kind: 'folder',
          name,
          ...(auth ? { auth: auth as unknown as Record<string, unknown> } : {}),
          ...(events.preRequest ? { script: events.preRequest } : {}),
          children: readItems(item.item),
        };
      }
      requests += 1;
      const request = readRequest(item.request, name);
      // Postman keeps per-request TLS and redirect settings here.
      request.options = readBehavior(item.protocolProfileBehavior, request.options);
      request.tests = events.tests;
      request.extracts = events.extracts;
      request.preRequestScript = events.preRequest;
      return {
        kind: 'request',
        name,
        request: request as unknown as Record<string, unknown>,
      };
    });

  const collectionEvents = readPostmanEvents(data.event);
  if (collectionEvents.otherScripts) warnings.add('Test scripts were left out (checks are set in each request\'s Tests tab).');
  if (collectionEvents.preRequest) scripts += 1;
  const collectionAuth = readAuth(data.auth, 'collection');
  const items = readItems(data.item);
  if (scripts) {
    warnings.add(
      `${scripts === 1 ? 'A pre-request script was' : `${scripts} pre-request scripts were`} imported. Scripts run when the requests are sent and can send your variables elsewhere: read them first if you do not know where the collection comes from.`,
    );
  }
  return {
    kind: 'collection',
    name: str(data.info.name).trim().slice(0, 200) || 'Imported collection',
    items,
    auth: collectionAuth,
    script: collectionEvents.preRequest,
    variables,
    requests,
    folders,
    warnings: [...warnings],
  };
}
