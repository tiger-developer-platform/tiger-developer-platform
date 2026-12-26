import type { DatabaseType, HttpCollectionNode, HttpHeader, HttpMethod, HttpSendRequest, HttpSendResponse, QueryResult } from '@tiger-developer-platform/contracts';

import { createData, type ScenarioData } from './scenario-data.ts';
import { conditionHolds, createCondition, createRetry, DEFAULT_RETRY, describeCondition, type StepCondition, type StepRetry } from './scenario-flow.ts';
import { fillQueryVariables, keptQuery, queryResponse, queryTitle, type ResultQuery } from './scenario-query.ts';
import { fillGenerated } from './generated.ts';
import { fillVariables, newId, resolveVariables, type HttpRequestDraft, type KeyValue, type Variables } from './request.ts';
import type { RunItem } from './runner.ts';
import { applyScriptRequest, type ScriptLog, type ScriptOutcome } from './script.ts';
import { createExtracts, createTests, extractValues, QUERY_SOURCE_LABELS, runTests, type ExtractResult, type ExtractRow, type TestResult, type TestRow, type VariableScope } from './tests.ts';

/*
 * API test scenarios: steps that send saved requests in order. Each request
 * step can add its own checks and values to pass on. A run is isolated: the
 * values it sets live only in the run, nothing is written back to the
 * environment or the collections.
 */

/** Test data of the scenario (plain values: secrets belong in an environment). */
export type ScenarioVariable = KeyValue;

export interface RequestStep {
  id: string;
  kind: 'request';
  enabled: boolean;
  /** The saved request it sends. */
  nodeId: string;
  /** Shown instead of the request's name ('' for the request's name). */
  label: string;
  /** Also runs the checks and value saves of the request itself. */
  requestChecks: boolean;
  tests: TestRow[];
  extracts: ExtractRow[];
  /** Runs the step only when this holds (null: always). */
  condition: StepCondition | null;
  /** Tries again while the step fails. */
  retry: StepRetry;
}

export interface DelayStep {
  id: string;
  kind: 'delay';
  enabled: boolean;
  ms: number;
}

/** A query on a saved database connection, checked like a response. */
export interface QueryStep {
  id: string;
  kind: 'query';
  enabled: boolean;
  /** Database connection ('' until one is chosen). */
  connectionId: string;
  label: string;
  /** SQL (or a MongoDB query); {{variables}} are written in as literals. */
  query: string;
  tests: TestRow[];
  extracts: ExtractRow[];
  condition: StepCondition | null;
  retry: StepRetry;
}

export type ScenarioStep = RequestStep | DelayStep | QueryStep;

/** 'active': the environment selected in the app; 'none': no environment; else an environment id. */
export type ScenarioEnvironment = 'active' | 'none' | (string & {});

export interface ScenarioDefinition {
  description: string;
  variables: ScenarioVariable[];
  steps: ScenarioStep[];
  environment: ScenarioEnvironment;
  /** Rows to run the steps with, one iteration each (null: `iterations` times). */
  data: ScenarioData | null;
  iterations: number;
  /** Wait between request steps, in ms. */
  delayMs: number;
  stopOnFailure: boolean;
}

export const MAX_ITERATIONS = 1000;
export const MAX_DELAY_MS = 600_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const whole = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export const requestStep = (nodeId: string, partial: Partial<RequestStep> = {}): RequestStep => ({
  id: newId(),
  kind: 'request',
  enabled: true,
  nodeId,
  label: '',
  requestChecks: true,
  tests: [],
  extracts: [],
  condition: null,
  retry: { ...DEFAULT_RETRY },
  ...partial,
});

export const delayStep = (ms = 1000): DelayStep => ({ id: newId(), kind: 'delay', enabled: true, ms });

export const queryStep = (connectionId = '', partial: Partial<QueryStep> = {}): QueryStep => ({
  id: newId(),
  kind: 'query',
  enabled: true,
  connectionId,
  label: '',
  query: '',
  tests: [],
  extracts: [],
  condition: null,
  retry: { ...DEFAULT_RETRY },
  ...partial,
});

function createStep(value: unknown): ScenarioStep | null {
  if (!isObject(value)) return null;
  const id = text(value.id) || newId();
  const enabled = value.enabled !== false;
  if (value.kind === 'delay') return { id, kind: 'delay', enabled, ms: whole(value.ms, 1000, 0, MAX_DELAY_MS) };
  if (value.kind === 'query') {
    return {
      id,
      kind: 'query',
      enabled,
      connectionId: text(value.connectionId),
      label: text(value.label),
      query: text(value.query),
      tests: createTests(value.tests),
      extracts: createExtracts(value.extracts),
      condition: createCondition(value.condition),
      retry: createRetry(value.retry, MAX_DELAY_MS),
    };
  }
  if (value.kind !== 'request' || !text(value.nodeId)) return null;
  return {
    id,
    kind: 'request',
    enabled,
    nodeId: text(value.nodeId),
    label: text(value.label),
    requestChecks: value.requestChecks !== false,
    tests: createTests(value.tests),
    extracts: createExtracts(value.extracts),
    condition: createCondition(value.condition),
    retry: createRetry(value.retry, MAX_DELAY_MS),
  };
}

/** A scenario from stored JSON (unknown fields dropped, missing ones filled). */
export function createDefinition(value: unknown = {}): ScenarioDefinition {
  const stored = isObject(value) ? value : {};
  return {
    description: text(stored.description),
    variables: (Array.isArray(stored.variables) ? stored.variables : []).filter(isObject).map((row) => ({
      id: text(row.id) || newId(),
      name: text(row.name),
      value: text(row.value),
      enabled: row.enabled !== false,
    })),
    steps: (Array.isArray(stored.steps) ? stored.steps : []).map(createStep).filter((step): step is ScenarioStep => step !== null),
    environment: text(stored.environment) || 'active',
    data: createData(stored.data),
    iterations: whole(stored.iterations, 1, 1, MAX_ITERATIONS),
    delayMs: whole(stored.delayMs, 0, 0, MAX_DELAY_MS),
    stopOnFailure: stored.stopOnFailure === true,
  };
}

/** The definition as stored. */
export const definitionJson = (definition: ScenarioDefinition) => JSON.parse(JSON.stringify(definition)) as Record<string, unknown>;

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/** The response as kept in a result: headers and at most RESULT_BODY_LIMIT characters of text. */
export interface ResultResponse {
  status: number;
  statusText: string;
  headers: HttpHeader[];
  contentType: string | null;
  /** Text body (cut to the limit); '' for binary content. */
  body: string;
  binary: boolean;
  /** Bytes received. */
  size: number;
  /** The body here is shorter than the response's. */
  cut: boolean;
}

export interface ScenarioStepResult {
  /** Unique within the run. */
  key: string;
  stepId: string;
  /** 1-based position of the step in the scenario. */
  position: number;
  /** 1-based. */
  iteration: number;
  /** The data row of the iteration (null without a data file). */
  data?: Variables | null;
  kind: ScenarioStep['kind'];
  name: string;
  /** "Collection / Folder" of the request ('' for other steps). */
  location: string;
  method: HttpMethod | null;
  /** Address the request went to (variables filled in). */
  url: string | null;
  status: number | null;
  totalMs: number | null;
  /** Why the step failed without a response. */
  error: string | null;
  tests: TestResult[];
  extracts: ExtractResult[];
  logs: ScriptLog[];
  response: ResultResponse | null;
  /** The request as sent, secrets included (only with `keepRequests`; never stored as it is). */
  sent?: HttpSendRequest | null;
  /** The query of a database step and its result. */
  query?: ResultQuery | null;
  /** The step did not run: its condition, as "{{userId}} is set". */
  skipped?: string | null;
  /** Tries made (more than 1 when the step was retried). */
  attempts?: number;
}

export interface ScenarioSummary {
  /** Request and database steps run. */
  steps: number;
  failedSteps: number;
  checks: number;
  failedChecks: number;
  stopped: boolean;
  totalMs: number;
}

/** A request step's saved request, as found when the run starts. */
export interface ResolvedRequest extends RunItem {
  collectionId: string;
  /** "Collection / Folder". */
  location: string;
}

export interface ScenarioDependencies {
  /** The saved request of a step (null: it was deleted). */
  resolve: (nodeId: string) => ResolvedRequest | null;
  /** Variables of a collection when the run starts. */
  collectionVariables: (collectionId: string) => Variables;
  /** Variables of the scenario's environment when the run starts. */
  environmentVariables: Variables;
  prepare: (item: RunItem, variables: Variables) => HttpSendRequest | Promise<HttpSendRequest>;
  send: (request: HttpSendRequest, signal: AbortSignal) => Promise<HttpSendResponse>;
  /** Runs the request's pre-request scripts (null when it has none). */
  preRequest?: (
    item: RunItem,
    variables: Record<VariableScope, Variables>,
    iteration: number,
    signal: AbortSignal,
    data: Variables | null,
  ) => Promise<ScriptOutcome | null>;
  /** A saved database connection (null: deleted). */
  connection?: (connectionId: string) => { name: string; type: DatabaseType } | null;
  /** Runs a query on a connection. */
  query?: (connectionId: string, query: string, signal: AbortSignal) => Promise<QueryResult>;
  onResult: (result: ScenarioStepResult) => void;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Pause before each request after the first, instead of the scenario's delay (load tests' think time). */
  stepDelayMs?: () => number;
  /** Adds the request sent to each result. */
  keepRequests?: boolean;
}

/** Characters of a response body kept in a result. */
export const RESULT_BODY_LIMIT = 32_000;

export const failedResult = (result: ScenarioStepResult) => result.error !== null || result.tests.some((test) => !test.passed);

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

function keptResponse(response: HttpSendResponse): ResultResponse {
  const binary = response.bodyEncoding !== 'text';
  const body = binary ? '' : response.body.slice(0, RESULT_BODY_LIMIT);
  return {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    contentType: response.contentType,
    body,
    binary,
    size: response.size,
    cut: response.truncated || (!binary && body.length < response.body.length),
  };
}

/** Iterations a run makes: one per data row, else the setting. */
export const iterationCount = (definition: ScenarioDefinition) => definition.data?.rows.length || definition.iterations;

/**
 * Runs the enabled steps in order, once per data row (or `iterations`
 * times). Values a step saves are used by the steps after it, within the run
 * only.
 */
export async function runScenario(definition: ScenarioDefinition, signal: AbortSignal, deps: ScenarioDependencies): Promise<ScenarioSummary> {
  const started = Date.now();
  const sleep = deps.sleep ?? defaultSleep;
  const summary: ScenarioSummary = { steps: 0, failedSteps: 0, checks: 0, failedChecks: 0, stopped: false, totalMs: 0 };

  // Layers, weakest first: each collection's, the environment's, the
  // scenario's, the values saved during the run, then the data row (as in
  // Postman, a row wins over values set by earlier requests).
  const collections = new Map<string, Variables>();
  const collectionLayer = (id: string) => {
    if (!collections.has(id)) collections.set(id, { ...deps.collectionVariables(id) });
    return collections.get(id)!;
  };
  // Database steps are in no collection: they read those of the scenario's requests, the first one winning.
  const collectionIds = [...new Set(definition.steps.flatMap((step) => (step.enabled && step.kind === 'request' ? (deps.resolve(step.nodeId)?.collectionId ?? []) : [])))];
  const allCollections = (): Variables => Object.assign({}, ...[...collectionIds].reverse().map(collectionLayer));
  const environment: Variables = { ...deps.environmentVariables };
  const scenario: Variables = {};
  // A generated value ({{$guid}}) is made once here, so all steps of the run share it.
  for (const variable of definition.variables) if (variable.enabled && variable.name.trim()) scenario[variable.name.trim()] = fillGenerated(variable.value);
  const saved: Variables = {};
  const set = (layer: Variables, values: Record<string, string | null>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === null) delete layer[name];
      else layer[name] = value;
    }
  };

  /** Counts a finished request or database step; true when the run stops on it. */
  const record = (result: ScenarioStepResult) => {
    summary.steps += 1;
    summary.checks += result.tests.length;
    summary.failedChecks += result.tests.filter((test) => !test.passed).length;
    if (failedResult(result)) summary.failedSteps += 1;
    deps.onResult(result);
    if (!definition.stopOnFailure || !failedResult(result)) return false;
    summary.stopped = true;
    return true;
  };

  /** One try of a database step: fills `result`, returns the values to save; throws on errors. */
  const tryQuery = async (step: QueryStep, result: ScenarioStepResult, data: Variables) => {
    const connection = step.connectionId ? (deps.connection?.(step.connectionId) ?? null) : null;
    if (!step.connectionId) throw new Error('Choose a database connection for this step.');
    if (!connection || !deps.query) throw new Error('The database connection of this step was deleted.');
    result.location = connection.name;
    if (!step.query.trim()) throw new Error('The step has no query.');
    const variables = { ...allCollections(), ...environment, ...scenario, ...saved, ...data };
    const query = fillQueryVariables(step.query, variables, connection.type);
    const output = await deps.query(step.connectionId, query, signal);
    const response = queryResponse(output);
    result.status = output.rowCount;
    result.totalMs = output.durationMs;
    result.query = keptQuery(connection.name, query, output);
    result.tests = runTests(step.tests, response, (value) => fillVariables(value, variables), QUERY_SOURCE_LABELS);
    result.extracts = extractValues(step.extracts, response, (value) => fillVariables(value, variables));
  };

  /** One try of a request step: fills `result`; throws on errors. */
  const tryRequest = async (step: RequestStep, resolved: ResolvedRequest, result: ScenarioStepResult, iteration: number, row: Variables | null) => {
    const data = row ?? {};
    const collection = collectionLayer(resolved.collectionId);
    let request: HttpRequestDraft = resolved.request;
    let locals: Variables = {};
    const scripted = deps.preRequest
      ? await deps.preRequest(
          resolved,
          // Scripts read the scenario and run values as environment values.
          { collection: { ...collection }, environment: { ...environment, ...scenario, ...saved, ...data } },
          iteration,
          signal,
          row,
        )
      : null;
    if (scripted) {
      result.logs = scripted.logs;
      set(collection, scripted.changes.collection);
      set(saved, scripted.changes.environment);
      if (signal.aborted) throw new Error('Cancelled.');
      if (scripted.error) throw new Error(`Pre-request script failed: ${scripted.error}`);
      request = applyScriptRequest(resolved.request, scripted.state.request);
      locals = scripted.state.locals;
      result.method = request.method;
    }
    if (!request.url.trim()) throw new Error('The request has no URL.');
    const variables = { ...collection, ...environment, ...scenario, ...saved, ...data, ...locals };
    const url = resolveVariables(request.url, variables);
    result.url = fillGenerated(url);
    // The address is sent with the generated values the result shows.
    if (result.url !== url) request = { ...request, url: result.url };
    const prepared = await deps.prepare({ ...resolved, request }, variables);
    // Set before sending: a request without an answer has it too.
    if (deps.keepRequests) result.sent = prepared;
    const response = await deps.send(prepared, signal);
    result.status = response.status;
    result.totalMs = response.totalMs;
    result.response = keptResponse(response);
    const tests = [...(step.requestChecks ? request.tests : []), ...step.tests];
    const extracts = [...(step.requestChecks ? request.extracts : []), ...step.extracts];
    result.tests = runTests(tests, response, (value) => fillVariables(value, variables));
    result.extracts = extractValues(extracts, response, (value) => fillVariables(value, variables));
  };

  /** Clears what a try wrote, before the next one. */
  const resetTry = (result: ScenarioStepResult) => {
    Object.assign(result, { url: null, status: null, totalMs: null, error: null, tests: [], extracts: [], logs: [], response: null, sent: null, query: null });
  };

  const steps = definition.steps.map((step, index) => ({ step, position: index + 1 })).filter(({ step }) => step.enabled);
  let sentAny = false;

  const iterations = iterationCount(definition);
  run: for (let iteration = 1; iteration <= iterations; iteration += 1) {
    const row: Variables | null = definition.data ? definition.data.rows[iteration - 1] : null;
    const data: Variables = row ?? {};
    for (const { step, position } of steps) {
      if (signal.aborted) {
        summary.stopped = true;
        break run;
      }
      const result: ScenarioStepResult = {
        key: `${iteration}-${position}-${step.id}`,
        stepId: step.id,
        position,
        iteration,
        data: row,
        kind: step.kind,
        name: step.kind === 'delay' ? `Wait ${step.ms} ms` : step.label,
        location: '',
        method: null,
        url: null,
        status: null,
        totalMs: null,
        error: null,
        tests: [],
        extracts: [],
        logs: [],
        response: null,
      };

      if (step.kind === 'delay') {
        const waitStarted = Date.now();
        await sleep(step.ms, signal);
        if (signal.aborted) {
          summary.stopped = true;
          break run;
        }
        result.totalMs = Date.now() - waitStarted;
        deps.onResult(result);
        continue;
      }

      const resolved = step.kind === 'request' ? deps.resolve(step.nodeId) : null;
      if (step.kind === 'query') {
        result.name = step.label || queryTitle(step.query) || 'Database query';
      } else if (resolved) {
        result.name = step.label || resolved.node.name;
        result.location = resolved.location;
        result.method = resolved.request.method;
      }

      // The condition reads the run's values (the request's collection layer included).
      const conditionVariables = { ...(resolved ? collectionLayer(resolved.collectionId) : allCollections()), ...environment, ...scenario, ...saved, ...data };
      if (!conditionHolds(step.condition, conditionVariables)) {
        result.skipped = step.condition ? describeCondition(step.condition) : '';
        deps.onResult(result);
        continue;
      }

      for (let attempt = 1; attempt <= step.retry.attempts; attempt += 1) {
        if (attempt > 1) {
          await sleep(step.retry.intervalMs, signal);
          resetTry(result);
        } else if (step.kind === 'request') {
          if (sentAny) await sleep(deps.stepDelayMs ? deps.stepDelayMs() : definition.delayMs, signal);
          sentAny = true;
        }
        if (signal.aborted) {
          summary.stopped = true;
          break run;
        }
        result.attempts = attempt;
        try {
          if (step.kind === 'query') {
            await tryQuery(step, result, data);
          } else {
            if (!resolved) throw new Error('The request of this step was deleted.');
            await tryRequest(step, resolved, result, iteration, row);
          }
        } catch (error) {
          if (signal.aborted) {
            summary.stopped = true;
            break run;
          }
          result.error = error instanceof Error ? error.message : String(error);
        }
        if (!failedResult(result)) break;
      }
      // Values are saved from the last try only.
      for (const extract of result.extracts) if (extract.value !== null) saved[extract.variable] = extract.value;
      if (record(result)) break run;
    }
  }
  summary.totalMs = Date.now() - started;
  return summary;
}

/** "Collection / Folder" of a saved request. */
export function locationOf(node: HttpCollectionNode, nodesById: Map<string, HttpCollectionNode>, collectionName: string): string {
  const path: string[] = [];
  for (let parent = node.parentId ? nodesById.get(node.parentId) : undefined; parent; parent = parent.parentId ? nodesById.get(parent.parentId) : undefined) {
    path.unshift(parent.name);
  }
  return [collectionName, ...path].join(' / ');
}

/** Step results from a saved run (unknown shapes dropped). */
export function createResults(value: unknown): ScenarioStepResult[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is ScenarioStepResult => isObject(row) && typeof row.key === 'string' && typeof row.stepId === 'string' && Array.isArray(row.tests),
  );
}
