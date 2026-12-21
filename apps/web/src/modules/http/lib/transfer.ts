/**
 * The app's own file for HTTP collections and environments: lossless (every
 * field of a request, checks, GraphQL, settings and auth) and versioned.
 * Secrets are left out unless asked for, like the connections file of the
 * database module. Postman files remain an export choice for sharing.
 */
import type {
  HttpCollection,
  HttpCollectionNode,
  HttpEnvironment,
  HttpEnvironmentVariable,
  HttpImportItem,
} from '@tiger-developer-platform/contracts';

import type { ImportedVariable } from './postman.ts';
import { exportPostmanCollection, exportPostmanEnvironment } from './postman-export.ts';
import { createAuth, createRequest, withoutSecrets, type HttpRequestDraft, type RequestAuth } from '@tiger-developer-platform/http-engine/request';

export const HTTP_FILE_FORMAT = 'tiger-developer-platform.http';
/** Files exported before the app was renamed (Tiger Database Studio). */
const LEGACY_HTTP_FILE_FORMAT = 'tiger-database-studio.http';
export const HTTP_FILE_VERSION = 1;
export const HTTP_FILE_EXTENSION = '.tdp-http.json';

export type ExportFormat = 'native' | 'postman';

/** What an export saves. */
export type ExportTarget =
  | { kind: 'collection'; collection: HttpCollection; nodes: HttpCollectionNode[] }
  | { kind: 'folder'; collection: HttpCollection; folder: HttpCollectionNode; nodes: HttpCollectionNode[] }
  | { kind: 'environment'; environment: HttpEnvironment }
  | { kind: 'all'; collections: HttpCollection[]; nodes: HttpCollectionNode[]; environments: HttpEnvironment[] };

export interface ExportOptions {
  /** Write secret variable values and auth secrets (tokens, passwords, keys); off: they are left empty. */
  includeSecrets: boolean;
}

export interface ExportFile {
  /** Suggested file name. */
  fileName: string;
  json: string;
  /** What could not be exported as it is. */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

export interface HttpFileVariable {
  name: string;
  value: string;
  enabled: boolean;
  secret: boolean;
}

export interface HttpFileItem {
  kind: 'folder' | 'request';
  name: string;
  /** Requests only. */
  request?: HttpRequestDraft;
  /** Folders only; null: the auth of the folder or collection above. */
  auth?: RequestAuth | null;
  /** Folders only: pre-request script (requests keep theirs in the request). */
  script?: string;
  /** Folders only. */
  items?: HttpFileItem[];
}

export interface HttpFileCollection {
  name: string;
  variables: HttpFileVariable[];
  /** Auth of the requests that inherit it; null: none. */
  auth: RequestAuth | null;
  /** Pre-request script run before each request. */
  script?: string;
  items: HttpFileItem[];
}

export interface HttpFileEnvironment {
  name: string;
  variables: HttpFileVariable[];
}

export interface HttpFile {
  format: typeof HTTP_FILE_FORMAT;
  version: number;
  exportedAt: string;
  /** false: secret values were left empty and must be entered again. */
  secretsIncluded: boolean;
  collections: HttpFileCollection[];
  environments: HttpFileEnvironment[];
}

const safeFileName = (name: string) => name.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim() || 'export';

/**
 * A folder exported on its own: a collection named after it, holding its
 * contents, the auth they inherit and the scripts that run before them (the
 * collection's and the folders' above it, in order, then its own).
 */
export function folderAsCollection(
  collection: HttpCollection,
  folder: HttpCollectionNode,
  nodes: HttpCollectionNode[],
): { collection: HttpCollection; nodes: HttpCollectionNode[] } {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let auth: Record<string, unknown> | null = null;
  for (let current: HttpCollectionNode | undefined = folder; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
    if (current.auth) {
      auth = current.auth;
      break;
    }
  }
  const scripts: string[] = [];
  for (let current: HttpCollectionNode | undefined = folder; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
    if (current.script.trim()) scripts.unshift(`// Folder "${current.name}"\n${current.script.trim()}`);
  }
  if (collection.script.trim()) scripts.unshift(`// Collection "${collection.name}"\n${collection.script.trim()}`);
  const inside = new Set([folder.id]);
  // Nodes are flat: repeat until no new descendant turns up.
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of nodes) {
      if (node.parentId && inside.has(node.parentId) && !inside.has(node.id)) {
        inside.add(node.id);
        grew = true;
      }
    }
  }
  return {
    collection: {
      ...collection,
      name: folder.name,
      auth: auth ?? collection.auth,
      // One script needs no label.
      script: scripts.length === 1 && folder.script.trim() && !collection.script.trim() ? folder.script : scripts.join('\n\n'),
    },
    nodes: nodes
      .filter((node) => node.id !== folder.id && inside.has(node.id))
      .map((node) => (node.parentId === folder.id ? { ...node, parentId: null } : node)),
  };
}

const fileVariable = (variable: HttpEnvironmentVariable, includeSecrets: boolean): HttpFileVariable => ({
  name: variable.name,
  value: variable.secret && !includeSecrets ? '' : variable.value,
  enabled: variable.enabled,
  secret: variable.secret,
});

const fileAuth = (auth: Record<string, unknown> | null, includeSecrets: boolean): RequestAuth | null => {
  if (!auth) return null;
  const value = createAuth(auth);
  return includeSecrets ? value : withoutSecrets(value);
};

function fileCollection(
  collection: HttpCollection,
  nodes: HttpCollectionNode[],
  options: ExportOptions,
  warnings: Set<string>,
): HttpFileCollection {
  const items = (parentId: string | null): HttpFileItem[] =>
    nodes
      .filter((node) => node.collectionId === collection.id && node.parentId === parentId)
      .sort((a, b) => a.position - b.position)
      .map((node): HttpFileItem => {
        if (node.kind === 'folder') {
          return {
            kind: 'folder',
            name: node.name,
            auth: fileAuth(node.auth, options.includeSecrets),
            ...(node.script.trim() ? { script: node.script } : {}),
            items: items(node.id),
          };
        }
        const request = createRequest(node.request);
        if (!options.includeSecrets) request.auth = withoutSecrets(request.auth);
        if (request.bodyMode === 'multipart' && request.multipart.some((row) => row.kind === 'file' && row.file && !row.file.path)) {
          warnings.add(`"${node.name}" has a file chosen in the browser; only its name is kept.`);
        }
        return { kind: 'request', name: node.name, request };
      });
  return {
    name: collection.name,
    variables: collection.variables.map((variable) => fileVariable(variable, options.includeSecrets)),
    auth: fileAuth(collection.auth, options.includeSecrets),
    ...(collection.script.trim() ? { script: collection.script } : {}),
    items: items(null),
  };
}

/** Collections and environments in the app's own file. */
export function exportNative(target: ExportTarget, options: ExportOptions, now = new Date()): ExportFile {
  const warnings = new Set<string>();
  let collections: HttpFileCollection[] = [];
  let environments: HttpFileEnvironment[] = [];
  let name: string;
  switch (target.kind) {
    case 'collection':
      collections = [fileCollection(target.collection, target.nodes, options, warnings)];
      name = target.collection.name;
      break;
    case 'folder': {
      const folder = folderAsCollection(target.collection, target.folder, target.nodes);
      collections = [fileCollection(folder.collection, folder.nodes, options, warnings)];
      name = target.folder.name;
      break;
    }
    case 'environment':
      environments = [{ name: target.environment.name, variables: target.environment.variables.map((variable) => fileVariable(variable, options.includeSecrets)) }];
      name = target.environment.name;
      break;
    case 'all':
      collections = target.collections.map((collection) => fileCollection(collection, target.nodes, options, warnings));
      environments = target.environments.map((environment) => ({
        name: environment.name,
        variables: environment.variables.map((variable) => fileVariable(variable, options.includeSecrets)),
      }));
      name = `HTTP ${now.toISOString().slice(0, 10)}`;
      break;
  }
  const file: HttpFile = {
    format: HTTP_FILE_FORMAT,
    version: HTTP_FILE_VERSION,
    exportedAt: now.toISOString(),
    secretsIncluded: options.includeSecrets,
    collections,
    environments,
  };
  return {
    fileName: `${safeFileName(name)}${HTTP_FILE_EXTENSION}`,
    json: `${JSON.stringify(file, null, 2)}\n`,
    warnings: [...warnings],
  };
}

/** Whether the target can be saved as a Postman file (one collection, folder or environment). */
export const postmanSupports = (target: ExportTarget) => target.kind !== 'all';

/** Saves the target in the chosen format. */
export function exportFile(target: ExportTarget, format: ExportFormat, options: ExportOptions): ExportFile {
  if (format === 'native') return exportNative(target, options);
  switch (target.kind) {
    case 'collection':
      return exportPostmanCollection(target.collection, target.nodes, options);
    case 'folder': {
      const folder = folderAsCollection(target.collection, target.folder, target.nodes);
      return exportPostmanCollection(folder.collection, folder.nodes, options);
    }
    case 'environment':
      return exportPostmanEnvironment(target.environment, options);
    case 'all':
      throw new Error('A Postman file holds one collection or environment.');
  }
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface NativeImportCollection {
  name: string;
  items: HttpImportItem[];
  variables: ImportedVariable[];
  auth: RequestAuth | null;
  script: string;
}

export interface NativeImport {
  kind: 'native';
  collections: NativeImportCollection[];
  environments: Array<{ name: string; variables: ImportedVariable[] }>;
  requests: number;
  folders: number;
  warnings: string[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

/** Whether parsed JSON is the app's own HTTP file. */
export const isNativeFile = (data: unknown) =>
  isObject(data) && (data.format === HTTP_FILE_FORMAT || data.format === LEGACY_HTTP_FILE_FORMAT);

const readVariables = (value: unknown): ImportedVariable[] =>
  list(value)
    .filter(isObject)
    .map((variable) => ({
      name: text(variable.name),
      value: text(variable.value),
      enabled: variable.enabled !== false,
      secret: variable.secret === true,
    }))
    .filter((variable) => variable.name);

/** Reads the app's own HTTP file. Throws when it is not one or was made by a newer version. */
export function parseNative(data: unknown): NativeImport {
  if (!isNativeFile(data)) throw new Error('The file is not a Tiger Developer Platform HTTP export.');
  const file = data as Json;
  if (typeof file.version !== 'number' || file.version > HTTP_FILE_VERSION) {
    throw new Error('The file was made by a newer version of Tiger Developer Platform; update the app to import it.');
  }
  let requests = 0;
  let folders = 0;
  let scripts = 0;
  const items = (value: unknown): HttpImportItem[] =>
    list(value)
      .filter(isObject)
      .map((item): HttpImportItem => {
        if (item.kind === 'folder') {
          folders += 1;
          if (text(item.script).trim()) scripts += 1;
          return {
            kind: 'folder',
            name: text(item.name, 'Folder'),
            auth: isObject(item.auth) ? (createAuth(item.auth) as unknown as Json) : null,
            script: text(item.script),
            children: items(item.items),
          };
        }
        requests += 1;
        // Normalized like a saved request: unknown fields go, missing ones get their defaults.
        const request = createRequest(item.request);
        if (request.preRequestScript.trim()) scripts += 1;
        return { kind: 'request', name: text(item.name, 'Request'), request: request as unknown as Json };
      });

  const collections = list(file.collections)
    .filter(isObject)
    .map((collection) => ({
      name: text(collection.name, 'Imported collection'),
      items: items(collection.items),
      variables: readVariables(collection.variables),
      auth: isObject(collection.auth) ? createAuth(collection.auth) : null,
      script: text(collection.script),
    }));
  const environments = list(file.environments)
    .filter(isObject)
    .map((environment) => ({ name: text(environment.name, 'Imported environment'), variables: readVariables(environment.variables) }));
  if (collections.length === 0 && environments.length === 0) throw new Error('The file holds no collections or environments.');

  scripts += collections.filter((collection) => collection.script.trim()).length;
  const warnings: string[] = [];
  if (scripts) {
    warnings.push(
      `${scripts === 1 ? 'A pre-request script is' : `${scripts} pre-request scripts are`} in this file. Scripts run when the requests are sent and can send your variables elsewhere: read them first if you do not know where the file comes from.`,
    );
  }
  if (file.secretsIncluded !== true) {
    warnings.push('Secrets (passwords, tokens, keys and secret variables) were left out of this file; enter them again where needed.');
  }
  return { kind: 'native', collections, environments, requests, folders, warnings };
}
