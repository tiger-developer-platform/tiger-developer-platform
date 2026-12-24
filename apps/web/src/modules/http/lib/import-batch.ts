import type { HttpImportItem } from '@tiger-developer-platform/contracts';
import { createAuth, createRequest, unresolvedVariables, type RequestAuth, type Variables } from '@tiger-developer-platform/http-engine/request';

import type { CurlImport } from './curl.ts';
import type { ImportedVariable, PostmanImport } from './postman.ts';
import type { NativeImport } from './transfer.ts';

export type ParsedImport = ({ kind: 'curl' } & CurlImport) | PostmanImport | NativeImport;

export interface ImportBatch {
  /** What to import, in order: environments before the collections that use them. */
  imports: ParsedImport[];
  /** Variables the collections use that no file, nor the active environment, defines. */
  missing: string[];
  /** The environment to select afterwards belongs to an imported collection. */
  selectEnvironment: boolean;
}

const valuesOf = (variables: ImportedVariable[]): Variables =>
  Object.fromEntries(variables.filter((variable) => variable.enabled && variable.name).map((variable) => [variable.name, variable.value]));

/** Names a script sets, which are defined once it has run. */
const namesSet = (script: string) => [...script.matchAll(/\.set\(\s*(['"`])([^'"`]+)\1/g)].map((match) => match[2]);

/** Saved values go to the collection: there is no environment to keep them in. */
const savedToCollection = (items: HttpImportItem[]): HttpImportItem[] =>
  items.map((item) => {
    if (item.kind === 'folder') return { ...item, children: savedToCollection(item.children ?? []) };
    const request = createRequest(item.request);
    request.extracts = request.extracts.map((row) => ({ ...row, scope: 'collection' as const }));
    return { ...item, request: request as unknown as Record<string, unknown> };
  });

function missingVariables(collection: Extract<PostmanImport, { kind: 'collection' }>, environment: Variables): string[] {
  const used = new Set<string>();
  const set = new Set(namesSet(collection.script));
  const variables = { ...valuesOf(collection.variables), ...environment };
  const auth = (value: RequestAuth) => unresolvedVariables(createRequest({ auth: value }), variables).forEach((name) => used.add(name));
  if (collection.auth) auth(collection.auth);
  const walk = (items: HttpImportItem[]) => {
    for (const item of items) {
      if (item.kind === 'folder') {
        if (item.auth) auth(createAuth(item.auth));
        namesSet(item.script ?? '').forEach((name) => set.add(name));
        walk(item.children ?? []);
        continue;
      }
      const request = createRequest(item.request);
      unresolvedVariables(request, variables).forEach((name) => used.add(name));
      namesSet(request.preRequestScript).forEach((name) => set.add(name));
      request.extracts.forEach((row) => set.add(row.variable));
    }
  };
  walk(collection.items);
  return [...used].filter((name) => !set.has(name));
}

/**
 * Files chosen together, made to work together: Postman's globals become
 * variables of the collections, and values the requests save go to the
 * collection when there is no environment to keep them in.
 */
export function prepareImports(parsed: ParsedImport[], activeEnvironment: Variables | null): ImportBatch {
  const collections = parsed.filter((item) => item.kind === 'collection');
  const isGlobals = (item: ParsedImport) => item.kind === 'environment' && item.globals === true;
  const globals = collections.length ? parsed.flatMap((item) => (item.kind === 'environment' && item.globals ? item.variables : [])) : [];
  const environments = parsed.filter((item) => item.kind === 'environment' && !(collections.length && isGlobals(item)));
  const others = parsed.filter((item) => item.kind === 'native' || item.kind === 'curl');
  const first = environments.find((item) => item.kind === 'environment');
  // The first environment of the files is the one selected after the import.
  const environment = first?.kind === 'environment' ? valuesOf(first.variables) : activeEnvironment;

  const missing = new Set<string>();
  const merged = collections.map((collection) => {
    const defined = new Set(collection.variables.map((variable) => variable.name));
    const result = {
      ...collection,
      items: environment ? collection.items : savedToCollection(collection.items),
      variables: [...collection.variables, ...globals.filter((variable) => !defined.has(variable.name))],
    };
    missingVariables(result, environment ?? {}).forEach((name) => missing.add(name));
    return result;
  });
  return { imports: [...environments, ...others, ...merged], missing: [...missing], selectEnvironment: collections.length > 0 && first !== undefined };
}
