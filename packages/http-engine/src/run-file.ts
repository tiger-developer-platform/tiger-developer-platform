import type { HttpCollectionsTree, HttpEnvironmentVariable, LoadBundle, LoadPlanConfig } from '@tiger-developer-platform/contracts';

import { createLoadConfig } from './load.ts';
import { createLoadBundle, loadBundleProblem, readLoadBundle } from './load-bundle.ts';
import { AUTH_SECRET_FIELDS, createAuth, createRequest, isVariableReference, type RequestAuth, type Variables } from './request.ts';
import { createDefinition, type ScenarioDefinition } from './scenario.ts';

/*
 * A scenario or load test in one file, to run it outside the app (see
 * apps/local-service/src/cli). Secrets are not written into it: their names
 * are listed and the values are given when it runs.
 */

export const RUN_FILE_FORMAT = 'tiger-developer-platform/run';
export const RUN_FILE_VERSION = 1;

export interface RunFile {
  format: typeof RUN_FILE_FORMAT;
  version: number;
  kind: 'scenario' | 'load';
  name: string;
  scenarioName: string;
  environmentName: string | null;
  /** Names of the variables that have no value in the file. */
  secrets: string[];
  /** Profile and thresholds of a load test. */
  config: LoadPlanConfig | null;
  bundle: LoadBundle;
}

export interface RunFileSource {
  kind: RunFile['kind'];
  name: string;
  scenarioName: string;
  definition: ScenarioDefinition;
  tree: HttpCollectionsTree;
  environment: { name: string; variables: HttpEnvironmentVariable[] } | null;
  config?: LoadPlanConfig | null;
}

const FIELD_NAMES: Record<(typeof AUTH_SECRET_FIELDS)[number], string> = { token: 'token', password: 'password', keyValue: 'api_key', clientSecret: 'client_secret' };

const slug = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

/** Variables the run sets itself, such as the token a login step saves. */
function savedVariables(definition: ScenarioDefinition, bundle: LoadBundle): string[] {
  const extracts = [
    ...definition.steps.flatMap((step) => (step.enabled && step.kind !== 'delay' ? step.extracts : [])),
    ...bundle.requests.flatMap((item) => createRequest(item.node.request).extracts),
  ];
  return extracts.filter((row) => row.enabled).map((row) => row.variable.trim());
}

/** Gathers what a run needs; throws when it cannot run outside the app. */
export function createRunFile({ kind, name, scenarioName, definition, tree, environment, config }: RunFileSource): RunFile {
  if (!definition.steps.some((step) => step.enabled && step.kind !== 'delay')) throw new Error(`"${scenarioName}" has no request step to run.`);
  if (definition.steps.some((step) => step.enabled && step.kind === 'query')) {
    throw new Error(`"${scenarioName}" has database steps. The command line has no database connections: turn those steps off, or keep running it in the app.`);
  }
  const bundle: LoadBundle = JSON.parse(JSON.stringify(createLoadBundle(definition, tree, environment)));
  const problem = loadBundleProblem(bundle);
  if (problem) throw new Error(problem);

  // Secrets written into auth settings become variables, one for each value.
  const authVariables = new Map<string, string>();
  const taken = new Set([...Object.values(bundle.collectionVariables), bundle.environmentVariables].flatMap(Object.keys));
  const withVariables = (stored: Record<string, unknown>, owner: string): Record<string, unknown> => {
    const auth: RequestAuth = createAuth(stored);
    for (const field of AUTH_SECRET_FIELDS) {
      const value = auth[field];
      if (!value || isVariableReference(value)) continue;
      const key = `${field}\n${value}`;
      let variable = authVariables.get(key);
      if (!variable) {
        const base = `${slug(owner) || 'auth'}_${FIELD_NAMES[field]}`;
        variable = base;
        for (let count = 2; taken.has(variable); count += 1) variable = `${base}_${count}`;
        taken.add(variable);
        authVariables.set(key, variable);
      }
      auth[field] = `{{${variable}}}`;
    }
    return auth as unknown as Record<string, unknown>;
  };
  for (const item of bundle.requests) {
    const request = item.node.request as Record<string, unknown> | null;
    if (request?.auth) request.auth = withVariables(request.auth as Record<string, unknown>, item.node.name);
    if (item.inheritedAuth) item.inheritedAuth = withVariables(item.inheritedAuth, item.location.split(' / ')[0]);
  }

  // Secret variables: only their names, and only of those something here may use.
  delete bundle.secrets;
  const leaveOut = (variables: Record<string, string>, rows: HttpEnvironmentVariable[]) => {
    const names = rows.filter((row) => row.secret && row.enabled && row.value).map((row) => row.name.trim());
    for (const name of names) delete variables[name];
    return names;
  };
  const secretNames = new Set(environment ? leaveOut(bundle.environmentVariables, environment.variables) : []);
  for (const collection of tree.collections) {
    const variables = bundle.collectionVariables[collection.id];
    // The environment wins over the collection.
    if (variables) for (const secret of leaveOut(variables, collection.variables)) if (!(secret in bundle.environmentVariables)) secretNames.add(secret);
  }
  const text = JSON.stringify(bundle);
  const given = new Set([...definition.variables.filter((row) => row.enabled).map((row) => row.name.trim()), ...savedVariables(definition, bundle)]);
  const used = [...secretNames].filter((secret) => secret && !given.has(secret) && text.includes(JSON.stringify(secret).slice(1, -1)));

  return {
    format: RUN_FILE_FORMAT,
    version: RUN_FILE_VERSION,
    kind,
    name,
    scenarioName,
    environmentName: environment?.name ?? null,
    secrets: [...new Set([...used, ...authVariables.values()])].sort(),
    config: kind === 'load' ? createLoadConfig(config) : null,
    bundle,
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads a run file; throws when it is something else. */
export function readRunFile(source: string): RunFile {
  let value: unknown;
  try {
    value = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (!isObject(value) || value.format !== RUN_FILE_FORMAT || (value.kind !== 'scenario' && value.kind !== 'load')) {
    throw new Error('This is not a scenario or load test exported for the command line.');
  }
  if (typeof value.version !== 'number' || value.version > RUN_FILE_VERSION) throw new Error('The file was exported by a newer version of the app: update the command line tool.');
  const text = (item: unknown, fallback: string) => (typeof item === 'string' && item ? item : fallback);
  const name = text(value.name, 'Scenario');
  return {
    format: RUN_FILE_FORMAT,
    version: RUN_FILE_VERSION,
    kind: value.kind,
    name,
    scenarioName: text(value.scenarioName, name),
    environmentName: typeof value.environmentName === 'string' ? value.environmentName : null,
    secrets: (Array.isArray(value.secrets) ? value.secrets : []).filter((item): item is string => typeof item === 'string'),
    config: value.kind === 'load' ? createLoadConfig(value.config) : null,
    bundle: readLoadBundle(value.bundle),
  };
}

/** The scenario and bundle to run with `values` filled in; they win over the variables of the file. */
export function fillRunFile(file: RunFile, values: Variables): { definition: ScenarioDefinition; bundle: LoadBundle; missing: string[] } {
  const definition = createDefinition(file.bundle.definition);
  return {
    definition: { ...definition, variables: definition.variables.filter((row) => !(row.name.trim() in values)) },
    bundle: {
      ...file.bundle,
      environmentVariables: { ...file.bundle.environmentVariables, ...values },
      secrets: file.secrets.flatMap((name) => values[name] || []),
    },
    missing: file.secrets.filter((name) => !(name in values)),
  };
}
