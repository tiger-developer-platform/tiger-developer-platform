import type { HttpCollection, HttpCollectionNode, HttpEnvironment, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import { toPostmanPreRequestEvent, toPostmanTestScript } from './postman-tests.ts';
import { toPostmanTls } from './postman-tls.ts';
import {
  createAuth,
  createRequest,
  customTls,
  DEFAULT_MAX_REDIRECTS,
  withoutSecrets,
  type KeyValue,
  type RequestAuth,
  type RequestOptions,
} from '@tiger-developer-platform/http-engine/request';

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

type Json = Record<string, unknown>;

interface ExportOptions {
  /** Write secret variable values and auth secrets (tokens, passwords, keys); off: they are left empty. */
  includeSecrets: boolean;
}

export interface PostmanExport {
  /** Suggested file name. */
  fileName: string;
  json: string;
  /** What could not be exported as it is. */
  warnings: string[];
}

const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || 'export';

const setting = (key: string, value: string | boolean) => ({ key, value, type: typeof value === 'boolean' ? 'boolean' : 'string' });

/** Our auth → Postman auth. null: inherit (Postman's default when "auth" is absent). */
function toPostmanAuth(auth: RequestAuth, includeSecrets: boolean): Json | null {
  const value = includeSecrets ? auth : withoutSecrets(auth);
  switch (value.type) {
    case 'inherit':
      return null;
    case 'none':
      return { type: 'noauth' };
    case 'bearer':
      return { type: 'bearer', bearer: [setting('token', value.token)] };
    case 'basic':
      return { type: 'basic', basic: [setting('username', value.username), setting('password', value.password)] };
    case 'apikey':
      return { type: 'apikey', apikey: [setting('key', value.keyName), setting('value', value.keyValue), setting('in', value.keyIn)] };
    case 'oauth2': {
      const grant =
        value.grantType === 'client_credentials'
          ? 'client_credentials'
          : value.grantType === 'password'
            ? 'password_credentials'
            : // Postman has no device code grant; the name keeps it for an import back into this app.
              value.grantType === 'device_code'
              ? 'device_code'
              : value.usePkce
              ? 'authorization_code_with_pkce'
              : 'authorization_code';
      const rows = [
        setting('grant_type', grant),
        setting('accessTokenUrl', value.tokenUrl),
        setting('clientId', value.clientId),
        setting('clientSecret', value.clientSecret),
        setting('scope', value.scope),
        setting('client_authentication', value.clientAuth === 'body' ? 'body' : 'header'),
        setting('addTokenTo', 'header'),
      ];
      if (value.grantType === 'authorization_code') {
        rows.push(setting('authUrl', value.authUrl), setting('redirect_uri', value.redirectUri), setting('useBrowser', false));
        if (value.usePkce) rows.push(setting('challengeAlgorithm', 'S256'));
      }
      if (value.grantType === 'device_code') rows.push(setting('authUrl', value.authUrl));
      if (value.grantType === 'password') rows.push(setting('username', value.username), setting('password', value.password));
      return { type: 'oauth2', oauth2: rows };
    }
  }
}

const rowsOf = (rows: KeyValue[]) =>
  rows.filter((row) => row.name || row.value).map((row) => ({ key: row.name, value: row.value, ...(row.enabled ? {} : { disabled: true }) }));

/** Splits a URL (which may hold {{variables}}) into Postman's parts. */
function toPostmanUrl(raw: string, params: KeyValue[]): Json {
  const [beforeHash] = raw.split('#');
  const [base] = beforeHash.split('?');
  const match = /^(?:([a-z][\w+.-]*):\/\/)?([^/:?#]*)(?::(\d+|\{\{[^}]+\}\}))?(\/.*)?$/i.exec(base);
  const query = rowsOf(params);
  if (!match) return { raw, ...(query.length ? { query } : {}) };
  const [, protocol, host, port, path] = match;
  return {
    raw,
    ...(protocol ? { protocol } : {}),
    ...(host ? { host: host.split('.') } : {}),
    ...(port ? { port } : {}),
    ...(path ? { path: path.replace(/^\//, '').split('/') } : {}),
    ...(query.length ? { query } : {}),
  };
}

function toPostmanRequest(value: unknown, name: string, options: ExportOptions, warnings: Set<string>): Json {
  const draft = createRequest(value);
  const request: Json = {
    method: draft.method,
    header: rowsOf(draft.headers),
    url: toPostmanUrl(draft.url, draft.params),
  };
  const auth = toPostmanAuth(draft.auth, options.includeSecrets);
  if (auth) request.auth = auth;

  switch (draft.bodyMode) {
    case 'json':
    case 'text':
      request.body = { mode: 'raw', raw: draft.body, options: { raw: { language: draft.bodyMode === 'json' ? 'json' : 'text' } } };
      if (draft.bodyMode === 'json' && !draft.headers.some((row) => row.enabled && row.name.toLowerCase() === 'content-type')) {
        (request.header as Json[]).push({ key: 'Content-Type', value: 'application/json' });
      }
      break;
    case 'form':
      request.body = { mode: 'urlencoded', urlencoded: rowsOf(draft.form) };
      break;
    case 'graphql':
      request.body = { mode: 'graphql', graphql: { query: draft.graphql.query, variables: draft.graphql.variables } };
      if (!draft.headers.some((row) => row.enabled && row.name.toLowerCase() === 'content-type')) {
        (request.header as Json[]).push({ key: 'Content-Type', value: 'application/json' });
      }
      break;
    case 'multipart':
      request.body = {
        mode: 'formdata',
        formdata: draft.multipart
          .filter((row) => row.name || row.value || row.file)
          .map((row) => {
            const disabled = row.enabled ? {} : { disabled: true };
            if (row.kind !== 'file') return { key: row.name, value: row.value, type: 'text', ...disabled };
            if (row.file && !row.file.path) warnings.add(`"${name}" has a file chosen in the browser; Postman gets only its name.`);
            return {
              key: row.name,
              type: 'file',
              src: row.file ? (row.file.path ?? row.file.fileName) : null,
              ...(row.file?.contentType ? { contentType: row.file.contentType } : {}),
              ...disabled,
            };
          }),
      };
      break;
    case 'none':
      break;
  }
  return request;
}

const toPostmanVariable = (variable: HttpEnvironmentVariable, includeSecrets: boolean) => ({
  key: variable.name,
  value: variable.secret && !includeSecrets ? '' : variable.value,
  type: variable.secret ? 'secret' : 'default',
});

/** Request settings as Postman's protocolProfileBehavior (only those that differ from Postman's defaults). */
export function toPostmanBehavior(options: RequestOptions): Json {
  return {
    ...(options.followRedirects ? {} : { followRedirects: false }),
    ...(options.insecure ? { strictSSL: false } : {}),
    ...(options.maxRedirects !== DEFAULT_MAX_REDIRECTS ? { maxRedirects: options.maxRedirects } : {}),
    ...(options.followOriginalMethod ? { followOriginalHttpMethod: true } : {}),
    ...(options.followAuthorizationHeader ? { followAuthorizationHeader: true } : {}),
    ...(options.encodeUrl ? {} : { disableUrlEncoding: true }),
    ...(options.httpVersion === 'auto' ? { protocolVersion: 'auto' } : {}),
    // Only versions chosen in the request (TLS 1.0 and 1.1 are off by default here, and are often unavailable in Postman too).
    ...(customTls(options.tlsDisabledProtocols) ? { tlsDisabledProtocols: toPostmanTls(options.tlsDisabledProtocols) } : {}),
    ...(options.ciphers.length ? { tlsCipherSelection: options.ciphers } : {}),
  };
}

/** Warnings for script parts Postman does not have: the tdp name and tdp.crypto / pm.crypto. */
function warnScripts(script: string, warnings: Set<string>) {
  if (/\btdp\./.test(script)) warnings.add('Postman knows the script API only as pm: replace tdp. with pm. in scripts for Postman.');
  if (/\b(?:tdp|pm)\.crypto\./.test(script)) warnings.add('Postman has no crypto helpers (tdp.crypto); scripts that use them need CryptoJS there.');
}

/** A collection as a Postman Collection v2.1 file. */
export function exportPostmanCollection(
  collection: HttpCollection,
  nodes: HttpCollectionNode[],
  options: ExportOptions,
): PostmanExport {
  const warnings = new Set<string>();
  const children = (parentId: string | null): Json[] =>
    nodes
      .filter((node) => node.collectionId === collection.id && node.parentId === parentId)
      .sort((a, b) => a.position - b.position)
      .map((node) => {
        if (node.kind === 'folder') {
          warnScripts(node.script, warnings);
          const auth = node.auth ? toPostmanAuth(createAuth(node.auth), options.includeSecrets) : null;
          return {
            name: node.name,
            item: children(node.id),
            ...(auth ? { auth } : {}),
            ...(node.script.trim() ? { event: [toPostmanPreRequestEvent(node.script)] } : {}),
          };
        }
        const draft = createRequest(node.request);
        if (draft.options.timeoutSeconds !== 30) warnings.add('Request timeouts are not part of the Postman format and were left out.');
        if (draft.tests.length || draft.extracts.length) {
          warnings.add('Checks and variable saves become a Postman test script; editing that script in Postman can lose them.');
        }
        if (draft.auth.type === 'oauth2' && draft.auth.grantType === 'device_code') {
          warnings.add('Postman has no OAuth device code grant; it reads those requests as another grant type.');
        }
        const behavior = toPostmanBehavior(draft.options);
        const script = toPostmanTestScript(draft.tests, draft.extracts);
        warnScripts(draft.preRequestScript, warnings);
        const events = [
          ...(draft.preRequestScript.trim() ? [toPostmanPreRequestEvent(draft.preRequestScript)] : []),
          ...(script.length ? [{ listen: 'test', script: { type: 'text/javascript', exec: script } }] : []),
        ];
        return {
          name: node.name,
          request: toPostmanRequest(node.request, node.name, options, warnings),
          ...(events.length ? { event: events } : {}),
          ...(Object.keys(behavior).length ? { protocolProfileBehavior: behavior } : {}),
          response: [],
        };
      });

  warnScripts(collection.script, warnings);
  const auth = collection.auth ? toPostmanAuth(createAuth(collection.auth), options.includeSecrets) : null;
  const data = {
    info: { name: collection.name, schema: SCHEMA },
    item: children(null),
    ...(auth ? { auth } : {}),
    ...(collection.script.trim() ? { event: [toPostmanPreRequestEvent(collection.script)] } : {}),
    variable: collection.variables.map((variable) => ({
      ...toPostmanVariable(variable, options.includeSecrets),
      ...(variable.enabled ? {} : { disabled: true }),
    })),
  };
  return {
    fileName: `${safeFileName(collection.name)}.postman_collection.json`,
    json: `${JSON.stringify(data, null, 2)}\n`,
    warnings: [...warnings],
  };
}

/** An environment as a Postman environment file. */
export function exportPostmanEnvironment(environment: HttpEnvironment, options: ExportOptions): PostmanExport {
  const data = {
    name: environment.name,
    values: environment.variables.map((variable) => ({
      ...toPostmanVariable(variable, options.includeSecrets),
      enabled: variable.enabled,
    })),
    _postman_variable_scope: 'environment',
  };
  return {
    fileName: `${safeFileName(environment.name)}.postman_environment.json`,
    json: `${JSON.stringify(data, null, 2)}\n`,
    warnings: [],
  };
}
