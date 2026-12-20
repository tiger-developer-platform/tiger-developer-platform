import type { HttpCollectionNode, HttpMethod, HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import { createRequest, resolveVariables, type HttpRequestDraft, type Variables } from './request.ts';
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
  /** Values saved by a request, by scope, all of the run so far (for saving them). */
  onVariables?: (values: Record<VariableScope, Record<string, string>>) => void | Promise<void>;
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
  const saved: Record<VariableScope, Record<string, string>> = { collection: {}, environment: {} };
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
      // The environment wins over the collection, as when sending one request.
      const variables = { ...layers.collection, ...layers.environment };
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
      };
      try {
        if (!item.request.url.trim()) throw new Error('The request has no URL.');
        const response = await deps.send(await deps.prepare(item, variables), options.signal);
        step.status = response.status;
        step.totalMs = response.totalMs;
        step.tests = runTests(item.request.tests, response, (text) => resolveVariables(text, variables));
        step.extracts = extractValues(item.request.extracts, response);
        let changed = false;
        for (const extract of step.extracts) {
          if (extract.value === null) continue;
          layers[extract.scope][extract.variable] = extract.value;
          saved[extract.scope][extract.variable] = extract.value;
          changed = true;
        }
        if (changed) await deps.onVariables?.({ collection: { ...saved.collection }, environment: { ...saved.environment } });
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
