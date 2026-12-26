import type { HttpCollectionNode, HttpMethod, HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { createRequest, fillVariables, type HttpRequestDraft, type Variables } from './request.ts';
import { applyScriptRequest, type ScriptLog, type ScriptOutcome, type VariableChanges } from './script.ts';
import { extractValues, runTests, type ExtractResult, type TestResult, type VariableScope } from './tests.ts';

/** A request to run, in collection order. */
export interface RunItem {
  node: HttpCollectionNode;
  request: HttpRequestDraft;
  /** "Folder / Sub-folder" (empty at the top). */
  folder: string;
}

export interface RunStep {
  /** Unique within the run. */
  key: string;
  nodeId: string;
  name: string;
  folder: string;
  method: HttpMethod;
  /** 1-based. */
  iteration: number;
  status: number | null;
  totalMs: number | null;
  /** Why the request was not sent or got no response. */
  error: string | null;
  tests: TestResult[];
  extracts: ExtractResult[];
  /** What the pre-request scripts wrote to the console. */
  logs: ScriptLog[];
}

export interface RunOptions {
  iterations: number;
  /** Wait between requests, in ms. */
  delayMs: number;
  /** Stops after the first request that fails (no response, or a failed check). */
  stopOnFailure: boolean;
  signal: AbortSignal;
}

export interface RunDependencies {
  /** Collection and environment variables when the run starts. */
  collectionVariables: Variables;
  environmentVariables: Variables;
  /** The request for the service (inherited auth and the given variables filled in). */
  prepare: (item: RunItem, variables: Variables) => HttpSendRequest | Promise<HttpSendRequest>;
  send: (request: HttpSendRequest, signal: AbortSignal) => Promise<HttpSendResponse>;
  onStep: (step: RunStep) => void;
  /**
   * Runs the item's pre-request scripts with the run's variables so far
   * (null when it has none).
   */
  preRequest?: (item: RunItem, variables: Record<VariableScope, Variables>, iteration: number, signal: AbortSignal) => Promise<ScriptOutcome | null>;
  /** Values set (null: removed) by scripts and saves, by scope, all of the run so far (for saving them). */
  onVariables?: (values: VariableChanges) => void | Promise<void>;
  /** Waits; replaceable in tests. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface RunSummary {
  requests: number;
  failedRequests: number;
  checks: number;
  failedChecks: number;
  /** Stopped by the user or by "stop on failure". */
  stopped: boolean;
  totalMs: number;
}

/** The requests under a collection (`folderId` null) or a folder, depth first in their saved order. */
export function runOrder(nodes: HttpCollectionNode[], collectionId: string, folderId: string | null): RunItem[] {
  const children = new Map<string | null, HttpCollectionNode[]>();
  for (const node of nodes) {
    if (node.collectionId !== collectionId) continue;
    const list = children.get(node.parentId) ?? [];
    list.push(node);
    children.set(node.parentId, list);
  }
  const items: RunItem[] = [];
  const walk = (parentId: string | null, folder: string[]) => {
    for (const node of [...(children.get(parentId) ?? [])].sort((a, b) => a.position - b.position)) {
      if (node.kind === 'folder') walk(node.id, [...folder, node.name]);
      else items.push({ node, request: createRequest(node.request), folder: folder.join(' / ') });
    }
  };
  walk(folderId, []);
  return items;
}

const failed = (step: RunStep) => step.error !== null || step.tests.some((test) => !test.passed);

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/**
 * Sends the items in order (repeated `iterations` times). Values a request
 * saves into variables are used by the requests after it.
 */
export async function runCollection(items: RunItem[], options: RunOptions, deps: RunDependencies): Promise<RunSummary> {
  const started = Date.now();
  const layers: Record<VariableScope, Variables> = {
    collection: { ...deps.collectionVariables },
    environment: { ...deps.environmentVariables },
  };
  const saved: VariableChanges = { collection: {}, environment: {} };
  const keep = (scope: VariableScope, values: Record<string, string | null>) => {
    if (!Object.keys(values).length) return false;
    for (const [name, value] of Object.entries(values)) {
      if (value === null) delete layers[scope][name];
      else layers[scope][name] = value;
      saved[scope][name] = value;
    }
    return true;
  };
  const report = () => deps.onVariables?.({ collection: { ...saved.collection }, environment: { ...saved.environment } });
  const sleep = deps.sleep ?? defaultSleep;
  const summary: RunSummary = { requests: 0, failedRequests: 0, checks: 0, failedChecks: 0, stopped: false, totalMs: 0 };

  run: for (let iteration = 1; iteration <= options.iterations; iteration += 1) {
    for (const [index, item] of items.entries()) {
      if (options.signal.aborted) {
        summary.stopped = true;
        break run;
      }
      if (summary.requests > 0) await sleep(options.delayMs, options.signal);
      if (options.signal.aborted) {
        summary.stopped = true;
        break run;
      }
      const step: RunStep = {
        key: `${iteration}-${index}-${item.node.id}`,
        nodeId: item.node.id,
        name: item.node.name,
        folder: item.folder,
        method: item.request.method,
        iteration,
        status: null,
        totalMs: null,
        error: null,
        tests: [],
        extracts: [],
        logs: [],
      };
      try {
        let request = item.request;
        let locals: Variables = {};
        const scripted = deps.preRequest
          ? await deps.preRequest(item, { collection: { ...layers.collection }, environment: { ...layers.environment } }, iteration, options.signal)
          : null;
        if (scripted) {
          step.logs = scripted.logs;
          const setCollection = keep('collection', scripted.changes.collection);
          const setEnvironment = keep('environment', scripted.changes.environment);
          if (setCollection || setEnvironment) await report();
          if (options.signal.aborted) throw new Error('Cancelled.');
          if (scripted.error) throw new Error(`Pre-request script failed: ${scripted.error}`);
          request = applyScriptRequest(item.request, scripted.state.request);
          locals = scripted.state.locals;
          step.method = request.method;
        }
        if (!request.url.trim()) throw new Error('The request has no URL.');
        // The environment wins over the collection, as when sending one request; pm.variables win over both.
        const variables = { ...layers.collection, ...layers.environment, ...locals };
        const response = await deps.send(await deps.prepare({ ...item, request }, variables), options.signal);
        step.status = response.status;
        step.totalMs = response.totalMs;
        step.tests = runTests(request.tests, response, (text) => fillVariables(text, variables));
        step.extracts = extractValues(request.extracts, response, (text) => fillVariables(text, variables));
        const values: Record<VariableScope, Record<string, string>> = { collection: {}, environment: {} };
        for (const extract of step.extracts) if (extract.value !== null) values[extract.scope][extract.variable] = extract.value;
        const setCollection = keep('collection', values.collection);
        const setEnvironment = keep('environment', values.environment);
        if (setCollection || setEnvironment) await report();
      } catch (error) {
        if (options.signal.aborted) {
          summary.stopped = true;
          break run;
        }
        step.error = error instanceof Error ? error.message : String(error);
      }
      summary.requests += 1;
      summary.checks += step.tests.length;
      summary.failedChecks += step.tests.filter((test) => !test.passed).length;
      if (failed(step)) summary.failedRequests += 1;
      deps.onStep(step);
      if (options.stopOnFailure && failed(step)) {
        summary.stopped = true;
        break run;
      }
    }
  }
  summary.totalMs = Date.now() - started;
  return summary;
}
