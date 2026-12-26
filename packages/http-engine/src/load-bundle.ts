import type {
  HttpCollectionsTree,
  HttpEnvironmentVariable,
  HttpSendRequest,
  HttpSendResponse,
  LoadBundle,
  QueryResult,
  DatabaseType,
} from '@tiger-developer-platform/contracts';

import { inheritedAuthOf, preRequestScripts } from './collection-tree.ts';
import { graphqlVariablesProblem } from './graphql.ts';
import { createAuth, createRequest, filesInMemory, toSendRequest, variablesOf, withInheritedAuth, type RequestAuth } from './request.ts';
import { definitionJson, locationOf, type ResolvedRequest, type ScenarioDefinition, type ScenarioDependencies } from './scenario.ts';
import { runScripts, scriptRequestOf } from './script.ts';

/*
 * A load run gets the scenario and everything its requests take from their
 * collections in one bundle, gathered by the UI when it starts.
 */

/** Request steps' saved requests, deduplicated, in step order. */
const requestNodeIds = (definition: ScenarioDefinition) => [
  ...new Set(definition.steps.flatMap((step) => (step.enabled && step.kind === 'request' ? [step.nodeId] : []))),
];

/** Values of the variables marked secret. */
const secretsOf = (owner: { variables: HttpEnvironmentVariable[] } | null) => (owner?.variables ?? []).filter((variable) => variable.secret && variable.value).map((variable) => variable.value);

/** Gathers the scenario's requests with their inherited auth and scripts, and the variables they use. */
export function createLoadBundle(definition: ScenarioDefinition, tree: HttpCollectionsTree, environment: { variables: HttpEnvironmentVariable[] } | null): LoadBundle {
  const nodesById = new Map(tree.nodes.map((node) => [node.id, node]));
  const bundle: LoadBundle = { definition: definitionJson(definition), requests: [], collectionVariables: {}, environmentVariables: variablesOf(environment) };
  const secrets = new Set(secretsOf(environment));
  for (const nodeId of requestNodeIds(definition)) {
    const node = nodesById.get(nodeId);
    const collection = node ? tree.collections.find((item) => item.id === node.collectionId) : undefined;
    // Deleted requests are left out: the run reports them as the scenario does.
    if (!node || node.kind !== 'request' || !collection) continue;
    const inherited = inheritedAuthOf(node, collection, nodesById);
    const location = locationOf(node, nodesById, collection.name);
    bundle.requests.push({
      node,
      collectionId: collection.id,
      location,
      folder: location.split(' / ').slice(1).join(' / '),
      inheritedAuth: inherited.auth ? (JSON.parse(JSON.stringify(inherited.auth)) as Record<string, unknown>) : null,
      inheritedOwner: inherited.owner,
      scripts: preRequestScripts(node, collection, nodesById, createRequest(node.request)),
    });
    bundle.collectionVariables[collection.id] ??= variablesOf(collection);
    for (const secret of secretsOf(collection)) secrets.add(secret);
  }
  return { ...bundle, secrets: [...secrets] };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text values of an object (others dropped). */
const textMap = (value: unknown): Record<string, string> =>
  Object.fromEntries(Object.entries(isObject(value) ? value : {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** A bundle received from outside, with unknown shapes dropped (the requests are normalized when used). */
export function readLoadBundle(value: unknown): LoadBundle {
  const bundle = isObject(value) ? value : {};
  const requests = (Array.isArray(bundle.requests) ? bundle.requests : []).filter(isObject).flatMap((item) => {
    const node = isObject(item.node) ? item.node : null;
    if (!node || typeof node.id !== 'string' || node.kind !== 'request') return [];
    return [
      {
        node: { ...node, name: text(node.name), request: isObject(node.request) ? node.request : {} } as unknown as LoadBundle['requests'][number]['node'],
        collectionId: text(item.collectionId),
        location: text(item.location),
        folder: text(item.folder),
        inheritedAuth: isObject(item.inheritedAuth) ? item.inheritedAuth : null,
        inheritedOwner: typeof item.inheritedOwner === 'string' ? item.inheritedOwner : null,
        scripts: (Array.isArray(item.scripts) ? item.scripts : [])
          .filter(isObject)
          .map((script) => ({ source: text(script.source), code: text(script.code) }))
          .filter((script) => script.code.trim()),
      },
    ];
  });
  return {
    definition: isObject(bundle.definition) ? bundle.definition : {},
    requests,
    collectionVariables: Object.fromEntries(Object.entries(isObject(bundle.collectionVariables) ? bundle.collectionVariables : {}).map(([id, variables]) => [id, textMap(variables)])),
    environmentVariables: textMap(bundle.environmentVariables),
    secrets: (Array.isArray(bundle.secrets) ? bundle.secrets : []).filter((secret): secret is string => typeof secret === 'string'),
  };
}

/** Why the bundle cannot be load tested (null when it can). */
export function loadBundleProblem(bundle: LoadBundle): string | null {
  for (const item of bundle.requests) {
    const request = createRequest(item.node.request);
    const inherited = item.inheritedAuth ? createAuth(item.inheritedAuth) : null;
    if (filesInMemory(withInheritedAuth(request, inherited)).length) {
      return `"${item.node.name}" sends a file chosen in the browser. Load tests and command line runs can only send files saved with their path.`;
    }
  }
  return null;
}

/** What a run sends with and queries through (the service's own client and connections). */
export interface LoadHost {
  send: (request: HttpSendRequest, signal: AbortSignal) => Promise<HttpSendResponse>;
  connection?: (connectionId: string) => { name: string; type: DatabaseType } | null;
  query?: (connectionId: string, query: string, signal: AbortSignal) => Promise<QueryResult>;
}

interface BundledRequest extends ResolvedRequest {
  inherited: RequestAuth | null;
  inheritedOwner: string | null;
  scripts: LoadBundle['requests'][number]['scripts'];
}

/** The scenario engine's dependencies for a bundle (the same for every user and iteration). */
export function bundleDependencies(
  bundle: LoadBundle,
  environmentName: string | null,
  host: LoadHost,
): Omit<ScenarioDependencies, 'onResult' | 'stepDelayMs' | 'keepRequests'> {
  const requests = new Map<string, BundledRequest>(
    bundle.requests.map((item) => [
      item.node.id,
      {
        node: item.node,
        request: createRequest(item.node.request),
        folder: item.folder,
        collectionId: item.collectionId,
        location: item.location,
        inherited: item.inheritedAuth ? createAuth(item.inheritedAuth) : null,
        inheritedOwner: item.inheritedOwner,
        scripts: item.scripts,
      },
    ]),
  );
  return {
    resolve: (nodeId) => requests.get(nodeId) ?? null,
    collectionVariables: (collectionId) => bundle.collectionVariables[collectionId] ?? {},
    environmentVariables: bundle.environmentVariables,
    prepare: (item, variables) => {
      const bundled = requests.get(item.node.id);
      const inherited = bundled?.inherited ?? null;
      const graphqlProblem = item.request.bodyMode === 'graphql' ? graphqlVariablesProblem(item.request.graphql.variables) : null;
      if (graphqlProblem) throw new Error(graphqlProblem);
      if (filesInMemory(withInheritedAuth(item.request, inherited)).length) throw new Error('Files chosen in the browser cannot be sent outside the HTTP client.');
      const owner = item.request.auth.type === 'inherit' ? (bundled?.inheritedOwner ?? null) : `node-${item.node.id}`;
      return toSendRequest(item.request, variables, inherited, {}, owner);
    },
    preRequest: (item, variables, iteration, signal, data) => {
      const scripts = requests.get(item.node.id)?.scripts ?? [];
      if (!scripts.length) return Promise.resolve(null);
      return runScripts(
        scripts,
        {
          variables,
          locals: {},
          request: scriptRequestOf(item.request),
          // In a scenario run both scopes are the run's own, so scripts may always set them.
          scopes: { environment: true, collection: true },
          environmentName,
          requestName: item.node.name,
          iteration,
          iterationData: data ?? {},
        },
        { send: host.send, signal, insecure: item.request.options.insecure },
      );
    },
    send: host.send,
    connection: host.connection,
    query: host.query,
  };
}
