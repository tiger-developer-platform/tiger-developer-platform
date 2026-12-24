import type { HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';
import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle, QuickJSRuntime, QuickJSWASMModule } from 'quickjs-emscripten-core';

import { generatedVariable } from './generated.ts';
import { HTTP_METHODS, bodyAllowed, keyValue, paramsFromUrl, withScheme, type HttpRequestDraft, type Variables } from './request.ts';
import { SCRIPT_PRELUDE } from './script-prelude.ts';
import type { VariableScope } from './tests.ts';

/**
 * Pre-request scripts: JavaScript run before a request is sent, in a QuickJS
 * interpreter compiled to WebAssembly. A script has no DOM, storage or
 * network of its own: it reaches the outside only through the `tdp` API
 * (also named `pm`, as in Postman): variables, the request being sent, and
 * tdp.sendRequest, which goes through the service like any other request.
 */

/** The request as a script sees and changes it ({{variables}} not yet filled in). */
export interface ScriptRequest {
  method: string;
  url: string;
  headers: Array<{ key: string; value: string }>;
  /** JSON and text bodies only; null when the request has another body or none. */
  body: { mode: 'raw'; raw: string } | null;
}

export interface ScriptState {
  variables: Record<VariableScope, Variables>;
  /** Set with pm.variables.set: used for this request only. */
  locals: Variables;
  request: ScriptRequest;
  /** Scopes the script may change (there is an active environment; the request is in a collection). */
  scopes: Record<VariableScope, boolean>;
  environmentName: string | null;
  requestName: string;
  /** 1-based iteration of a collection run (1 when sending one request). */
  iteration: number;
  /** The data row of a scenario iteration (tdp.iterationData). */
  iterationData?: Variables;
}

export type ScriptLogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';

export interface ScriptLog {
  level: ScriptLogLevel;
  text: string;
  /** Which script wrote it: "Collection", "Folder Users", "Request". */
  source: string;
}

/** One script to run, with where it comes from. */
export interface ScriptSource {
  source: string;
  code: string;
}

/** Changed variables by scope; null: removed. */
export type VariableChanges = Record<VariableScope, Record<string, string | null>>;

export interface ScriptOutcome {
  /** The state after the scripts (variables and request as they left them). */
  state: ScriptState;
  changes: VariableChanges;
  logs: ScriptLog[];
  /** Why a script failed ("Folder Users: ReferenceError: x is not defined"); null when all ran. */
  error: string | null;
}

export interface ScriptHost {
  send: (request: HttpSendRequest, signal: AbortSignal) => Promise<HttpSendResponse>;
  signal?: AbortSignal;
  /** Accept any TLS certificate in pm.sendRequest (follows the request's own option). */
  insecure?: boolean;
  /** Longest a script may run, requests included (default 60 s). */
  timeoutMs?: number;
  /** Seconds a pm.sendRequest may take (default 30). */
  sendTimeoutSeconds?: number;
}

const MEMORY_LIMIT = 64 * 1024 * 1024;
const STACK_LIMIT = 1024 * 1024;
const MAX_LOGS = 500;
const MAX_LOG_LENGTH = 20_000;

let modulePromise: Promise<QuickJSWASMModule> | null = null;

/** The interpreter, loaded on first use (about 1 MB of WebAssembly). */
function loadQuickJs(): Promise<QuickJSWASMModule> {
  modulePromise ??= (async () => {
    const [{ newQuickJSWASMModuleFromVariant }, variant] = await Promise.all([
      import('quickjs-emscripten-core'),
      import('@jitl/quickjs-singlefile-browser-release-sync'),
    ]);
    return newQuickJSWASMModuleFromVariant(variant.default);
  })().catch((error: unknown) => {
    modulePromise = null;
    throw error;
  });
  return modulePromise;
}

const emptyChanges = (): VariableChanges => ({ environment: {}, collection: {} });

const cloneState = (state: ScriptState): ScriptState => JSON.parse(JSON.stringify(state)) as ScriptState;

/** "TypeError: x is not a function (line 3)" for an error thrown by the script (its line, when the stack has one). */
function scriptErrorText(value: unknown): string {
  const text = errorText(value);
  const stack = value && typeof value === 'object' ? (value as { stack?: unknown }).stack : undefined;
  const line = typeof stack === 'string' ? /pre-request\.js:(\d+)/.exec(stack) : null;
  // The script starts on the second line of what is evaluated.
  return line && Number(line[1]) > 1 ? `${text} (line ${Number(line[1]) - 1})` : text;
}

/** "TypeError: x is not a function" from what a script threw. */
function errorText(value: unknown): string {
  if (value && typeof value === 'object') {
    const error = value as { name?: unknown; message?: unknown };
    if (typeof error.message === 'string') return typeof error.name === 'string' && error.name ? `${error.name}: ${error.message}` : error.message;
  }
  if (typeof value === 'string') return value;
  return JSON.stringify(value) ?? String(value);
}

const DIGESTS: Record<string, string> = { 'SHA-1': 'SHA-1', SHA1: 'SHA-1', 'SHA-256': 'SHA-256', SHA256: 'SHA-256', 'SHA-384': 'SHA-384', SHA384: 'SHA-384', 'SHA-512': 'SHA-512', SHA512: 'SHA-512' };

function encodeDigest(bytes: ArrayBuffer, encoding: string): string {
  const array = new Uint8Array(bytes);
  if (encoding === 'hex') return [...array].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (encoding === 'base64') {
    let binary = '';
    for (const byte of array) binary += String.fromCharCode(byte);
    return btoa(binary);
  }
  throw new Error(`Unknown encoding "${encoding}": use "hex" or "base64".`);
}

/** pm.crypto.hash and pm.crypto.hmac, with the Web Crypto API. */
async function digest(json: string): Promise<string> {
  const { algorithm, key, text, encoding } = JSON.parse(json) as { algorithm: unknown; key?: string; text: string; encoding: string };
  const name = DIGESTS[String(algorithm).toUpperCase()];
  if (!name) throw new Error(`Unknown algorithm "${String(algorithm)}": use SHA-1, SHA-256, SHA-384 or SHA-512.`);
  const data = new TextEncoder().encode(text);
  if (key === undefined) return encodeDigest(await crypto.subtle.digest(name, data), encoding);
  const cryptoKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: name }, false, ['sign']);
  return encodeDigest(await crypto.subtle.sign('HMAC', cryptoKey, data), encoding);
}

/**
 * Runs the scripts in order (collection, folders, request); each sees what
 * the ones before it changed. Stops at the first script that fails; the
 * variables it changed before failing are kept.
 */
export async function runScripts(scripts: ScriptSource[], initial: ScriptState, host: ScriptHost): Promise<ScriptOutcome> {
  let state = cloneState(initial);
  const changes = emptyChanges();
  const logs: ScriptLog[] = [];
  const pending = scripts.filter((script) => script.code.trim());
  if (!pending.length) return { state, changes, logs, error: null };

  let quickJs: QuickJSWASMModule;
  try {
    quickJs = await loadQuickJs();
  } catch (error) {
    return { state, changes, logs, error: `The script engine could not be loaded: ${errorText(error)}` };
  }
  for (const script of pending) {
    const result = await runOne(quickJs, script, state, host, (level, text) => {
      if (logs.length < MAX_LOGS) logs.push({ level, text: text.length > MAX_LOG_LENGTH ? `${text.slice(0, MAX_LOG_LENGTH)}…` : text, source: script.source });
    });
    if (result.state) {
      state = result.state;
      for (const scope of ['environment', 'collection'] as const) Object.assign(changes[scope], result.changes[scope]);
    }
    if (result.error !== null) return { state, changes, logs, error: `${script.source}: ${result.error}` };
  }
  return { state, changes, logs, error: null };
}

interface OneResult {
  state: ScriptState | null;
  changes: VariableChanges;
  error: string | null;
}

async function runOne(
  quickJs: QuickJSWASMModule,
  script: ScriptSource,
  state: ScriptState,
  host: ScriptHost,
  log: (level: ScriptLogLevel, text: string) => void,
): Promise<OneResult> {
  const runtime: QuickJSRuntime = quickJs.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT);
  runtime.setMaxStackSize(STACK_LIMIT);
  const deadline = Date.now() + (host.timeoutMs ?? 60_000);
  const controller = new AbortController();
  const abortFromHost = () => controller.abort();
  host.signal?.addEventListener('abort', abortFromHost, { once: true });
  if (host.signal?.aborted) controller.abort();
  runtime.setInterruptHandler(() => controller.signal.aborted || Date.now() > deadline);

  const context: QuickJSContext = runtime.newContext();
  const deferreds = new Set<QuickJSDeferredPromise>();
  let disposed = false;
  const pump = () => {
    if (disposed) return;
    const jobs = runtime.executePendingJobs();
    // Errors of async jobs reach the script's own promise; the copy here is dropped.
    if (jobs.error) jobs.error.dispose();
  };

  /** A host function returning a promise to the script. */
  const asyncFunction = (name: string, run: (argument: string) => Promise<string>) => {
    const fn = context.newFunction(name, (argument: QuickJSHandle) => {
      const input = context.getString(argument);
      const deferred = context.newPromise();
      deferreds.add(deferred);
      run(input).then(
        (value) => {
          if (disposed) return;
          const handle = context.newString(value);
          deferred.resolve(handle);
          handle.dispose();
        },
        (error: unknown) => {
          if (disposed) return;
          const handle = context.newError(errorText(error));
          deferred.reject(handle);
          handle.dispose();
        },
      );
      void deferred.settled.then(pump);
      return deferred.handle;
    });
    context.setProp(context.global, name, fn);
    fn.dispose();
  };

  const syncFunction = (name: string, run: (...args: string[]) => string | void) => {
    const fn = context.newFunction(name, (...args: QuickJSHandle[]) => {
      const value = run(...args.map((arg) => context.getString(arg)));
      return value === undefined ? context.undefined : context.newString(value);
    });
    context.setProp(context.global, name, fn);
    fn.dispose();
  };

  let promiseHandle: QuickJSHandle | null = null;
  try {
    const stateHandle = context.newString(JSON.stringify(state));
    context.setProp(context.global, '__stateJson', stateHandle);
    stateHandle.dispose();
    syncFunction('__host_log', (level, text) => log((['log', 'info', 'warn', 'error', 'debug'].includes(level) ? level : 'log') as ScriptLogLevel, text));
    syncFunction('__host_uuid', () => crypto.randomUUID());
    syncFunction('__host_generated', (name) => generatedVariable(name)?.generate());
    asyncFunction('__host_crypto', digest);
    asyncFunction('__host_send', async (json) => {
      const spec = JSON.parse(json) as Pick<HttpSendRequest, 'method' | 'url' | 'headers' | 'body'>;
      const response = await host.send(
        {
          method: spec.method,
          url: withScheme(spec.url),
          headers: spec.headers,
          body: spec.body,
          timeoutMs: (host.sendTimeoutSeconds ?? 30) * 1000,
          followRedirects: true,
          ...(host.insecure ? { insecure: true } : {}),
        },
        controller.signal,
      );
      return JSON.stringify(response);
    });

    const prelude = context.evalCode(SCRIPT_PRELUDE, 'prelude.js');
    if (prelude.error) {
      const error = context.dump(prelude.error);
      prelude.error.dispose();
      return { state: null, changes: emptyChanges(), error: `The script API could not start: ${errorText(error)}` };
    }
    prelude.value.dispose();

    // The script runs as the body of an async function: it may use await and return.
    const evaluated = context.evalCode(`(async () => {\n${script.code}\n})().then(() => __settle())`, 'pre-request.js');
    if (evaluated.error) {
      const error = context.dump(evaluated.error);
      evaluated.error.dispose();
      return { state: null, changes: emptyChanges(), error: scriptErrorText(error) };
    }
    promiseHandle = evaluated.value;
    const settled = context.resolvePromise(promiseHandle);
    pump();

    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<'stopped'>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve('stopped'), { once: true });
      timer = setTimeout(() => {
        controller.abort();
        resolve('stopped');
      }, Math.max(0, deadline - Date.now()));
    });
    const outcome = await Promise.race([settled, stopped]);
    clearTimeout(timer);

    // What the script changed so far, also when it failed.
    const read = () => {
      const result = context.evalCode('__result()');
      if (result.error) {
        result.error.dispose();
        return null;
      }
      const json = context.getString(result.value);
      result.value.dispose();
      return JSON.parse(json) as { changes: VariableChanges; locals: Variables; request: ScriptRequest; variables: ScriptState['variables'] };
    };

    if (outcome === 'stopped') {
      if (host.signal?.aborted) return { state: null, changes: emptyChanges(), error: 'Cancelled.' };
      return { state: null, changes: emptyChanges(), error: `The script did not finish within ${Math.round((host.timeoutMs ?? 60_000) / 1000)} seconds.` };
    }
    // The interrupt handler would stop reading the result after the deadline.
    runtime.setInterruptHandler(() => false);
    const after = read();
    const nextState = after ? { ...state, variables: after.variables, locals: after.locals, request: after.request } : null;
    if (outcome.error) {
      const error = context.dump(outcome.error);
      outcome.error.dispose();
      const interrupted = errorText(error) === 'InternalError: interrupted';
      return {
        state: nextState,
        changes: after?.changes ?? emptyChanges(),
        error: interrupted ? (host.signal?.aborted ? 'Cancelled.' : 'The script ran for too long and was stopped.') : scriptErrorText(error),
      };
    }
    outcome.value.dispose();
    return { state: nextState, changes: after?.changes ?? emptyChanges(), error: null };
  } finally {
    host.signal?.removeEventListener('abort', abortFromHost);
    controller.abort();
    disposed = true;
    for (const deferred of deferreds) if (deferred.alive) deferred.dispose();
    promiseHandle?.dispose();
    try {
      context.dispose();
      runtime.dispose();
    } catch {
      // A script stopped midway can leave objects the runtime still counts: dropped with the runtime.
    }
  }
}

// ---------------------------------------------------------------------------
// The request draft as a script sees it
// ---------------------------------------------------------------------------

/** The parts of a draft a script can read and change. */
export function scriptRequestOf(draft: HttpRequestDraft): ScriptRequest {
  const raw = bodyAllowed(draft.method) && (draft.bodyMode === 'json' || draft.bodyMode === 'text');
  return {
    method: draft.method,
    url: draft.url,
    headers: draft.headers.filter((row) => row.enabled && row.name.trim()).map((row) => ({ key: row.name, value: row.value })),
    body: raw ? { mode: 'raw', raw: draft.body } : null,
  };
}

/** The draft with what a script changed written in (throws when the method is not one the client sends). */
export function applyScriptRequest(draft: HttpRequestDraft, request: ScriptRequest): HttpRequestDraft {
  const before = scriptRequestOf(draft);
  let next = draft;
  if (request.method !== before.method) {
    const method = HTTP_METHODS.find((item) => item === request.method);
    if (!method) throw new Error(`The script set the method to "${request.method}", which is not one of ${HTTP_METHODS.join(', ')}.`);
    next = { ...next, method };
  }
  if (request.url !== before.url) next = { ...next, url: request.url, params: paramsFromUrl(request.url, next.params) };
  if (JSON.stringify(request.headers) !== JSON.stringify(before.headers)) {
    const enabled = draft.headers.filter((row) => row.enabled && row.name.trim());
    const rows = request.headers.map((header, index) => {
      const same = enabled[index];
      return same && same.name === header.key && same.value === header.value ? same : { ...keyValue(header.key, header.value), id: same?.id ?? keyValue().id };
    });
    next = { ...next, headers: [...rows, ...draft.headers.filter((row) => !row.enabled || !row.name.trim())] };
  }
  if (request.body && before.body && request.body.raw !== before.body.raw) next = { ...next, body: request.body.raw };
  return next;
}

/** Variables for filling in the request after its scripts: collection, then environment, then pm.variables. */
export const scriptVariables = (state: ScriptState): Variables => ({
  ...state.variables.collection,
  ...state.variables.environment,
  ...state.locals,
});

/** True when a script set or removed a variable. */
export const hasChanges = (changes: VariableChanges) => Object.keys(changes.environment).length > 0 || Object.keys(changes.collection).length > 0;

/** Names of the variables that scripts set with a constant name, as far as their code shows (comments left out). */
export function scriptVariableNames(scripts: ScriptSource[]): Set<string> {
  const names = new Set<string>();
  for (const { code } of scripts) {
    const text = code.replace(/^\s*\/\/.*$/gm, '');
    // setVar: the helper that converted JMeter scripts use (jmeter-script.ts).
    for (const match of text.matchAll(/\b(?:setVar|(?:tdp|pm)\.(?:variables|environment|collectionVariables)\.set)\(\s*(['"`])([^'"`\r\n]+)\1/g)) names.add(match[2]);
  }
  return names;
}
