import type { AiProvider, AiRequestFix, HttpScenario, HttpScenarioRunSummary, HttpSendResponse } from '@tiger-developer-platform/contracts';

import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import { createRequest, newId, type HttpRequestDraft } from '@tiger-developer-platform/http-engine/request';
import type { GraphqlSchema } from '@tiger-developer-platform/http-engine/graphql';
import type { AiReport } from './lib/ai-report';
import { createWebSocketDraft, type WebSocketDraft, type WebSocketEntry } from './lib/websocket';
import type { ExtractResult, TestResult } from '@tiger-developer-platform/http-engine/tests';
import type { ScriptLog } from '@tiger-developer-platform/http-engine/script';
import { createDefinition, definitionJson, type ScenarioDefinition, type ScenarioStepResult, type ScenarioSummary } from '@tiger-developer-platform/http-engine/scenario';

export const HTTP_REQUEST_KIND = 'http:request';

export interface HttpTab extends BaseTab {
  kind: typeof HTTP_REQUEST_KIND;
  /** Name given by the user; null shows the URL. */
  title: string | null;
  request: HttpRequestDraft;
  /** Last response (kept in memory only). */
  response: HttpSendResponse | null;
  /** Results of the request's checks and variable saves for that response (memory only). */
  testResults: TestResult[] | null;
  extractResults: ExtractResult[] | null;
  /** GraphQL schema read from the server (memory only). */
  graphqlSchema: GraphqlSchema | null;
  /** What the pre-request scripts wrote to the console on the last send (memory only); null: no scripts ran. */
  scriptLogs: ScriptLog[] | null;
  error: string | null;
  sending: boolean;
  /** The AI panel (memory only); null: closed. */
  aiFix: AiFixState | null;
  /** The request before AI changes and after them (JSON), to undo them until it is edited (memory only). */
  aiUndo: { before: HttpRequestDraft; after: string } | null;
  /** The saved request the tab edits (null: not saved in a collection). */
  saved: SavedLink | null;
}

/** The AI analysis of a tab's last result. */
export interface AiFixState {
  id: string;
  /** setup: AI is turned off; preview: the report waits for the user to send it. */
  status: 'setup' | 'preview' | 'running' | 'done' | 'failed';
  report: AiReport | null;
  /** Who the report goes to, as shown to the user. */
  target: AiProvider | null;
  /** The request that was analyzed (JSON): the changes are meant for it. */
  snapshot: string;
  result: AiRequestFix | null;
  error: string | null;
}

export interface SavedLink {
  nodeId: string;
  name: string;
  /** The request as last saved (JSON), to tell unsaved changes. */
  snapshot: string;
}

export const requestSnapshot = (request: HttpRequestDraft) => JSON.stringify(request);

/** The tab has changes that are not saved in its collection. */
export const isDirty = (tab: HttpTab) => tab.saved !== null && requestSnapshot(tab.request) !== tab.saved.snapshot;

function reviveLink(value: unknown): SavedLink | null {
  if (!value || typeof value !== 'object') return null;
  const link = value as Partial<SavedLink>;
  if (typeof link.nodeId !== 'string' || typeof link.name !== 'string' || typeof link.snapshot !== 'string') return null;
  return { nodeId: link.nodeId, name: link.name, snapshot: normalizedSnapshot(link.snapshot) };
}

/**
 * The snapshot in the current request shape, so that fields added in later
 * versions (with their defaults) do not count as unsaved changes.
 */
function normalizedSnapshot(snapshot: string): string {
  try {
    return requestSnapshot(createRequest(JSON.parse(snapshot)));
  } catch {
    return snapshot;
  }
}

export const isHttpTab = (tab: BaseTab): tab is HttpTab => tab.kind === HTTP_REQUEST_KIND;

export function createHttpTab(
  request?: Partial<HttpRequestDraft>,
  title: string | null = null,
  saved: SavedLink | null = null,
): HttpTab {
  return {
    saved,
    kind: HTTP_REQUEST_KIND,
    id: newId(),
    title,
    request: createRequest(request),
    response: null,
    testResults: null,
    extractResults: null,
    graphqlSchema: null,
    scriptLogs: null,
    error: null,
    sending: false,
    aiFix: null,
    aiUndo: null,
  };
}

/** Requests on their way, by tab id (cancelled when the tab closes). */
export const inFlight = new Map<string, AbortController>();

/** AI analyses going on, by tab id (cancelled when the tab closes). */
export const aiInFlight = new Map<string, AbortController>();

export const httpTabKinds: Array<TabKindDefinition<HttpTab>> = [
  {
    kind: HTTP_REQUEST_KIND,
    serialize: (tab) => ({
      kind: tab.kind,
      id: tab.id,
      title: tab.title,
      request: tab.request,
      saved: tab.saved,
      pinned: tab.pinned,
    }),
    revive: (stored) => ({
      ...createHttpTab(
        stored.request as Partial<HttpRequestDraft>,
        typeof stored.title === 'string' ? stored.title : null,
        reviveLink(stored.saved),
      ),
      id: typeof stored.id === 'string' ? stored.id : newId(),
      pinned: stored.pinned === true,
    }),
    detachBlocker: (tab) =>
      tab.sending || tab.aiFix?.status === 'running' ? 'Wait for the request to finish before moving it to another window.' : null,
    isBlank: (tab) => !tab.saved && !tab.request.url.trim() && !tab.request.body && !tab.request.graphql.query.trim(),
    dispose: (tab) => {
      inFlight.get(tab.id)?.abort();
      inFlight.delete(tab.id);
      aiInFlight.get(tab.id)?.abort();
      aiInFlight.delete(tab.id);
    },
  },
];

// ---------------------------------------------------------------------------
// WebSocket connections
// ---------------------------------------------------------------------------

export const WEBSOCKET_KIND = 'http:websocket';

export interface WebSocketTab extends BaseTab {
  kind: typeof WEBSOCKET_KIND;
  title: string | null;
  draft: WebSocketDraft;
  /** Connection state and log (memory only). */
  status: 'closed' | 'connecting' | 'open';
  connectionId: string | null;
  entries: WebSocketEntry[];
}

/** Tabs of the HTTP client module. */
export type HttpModuleTab = HttpTab | WebSocketTab | ScenarioTab;

export const isWebSocketTab = (tab: BaseTab): tab is WebSocketTab => tab.kind === WEBSOCKET_KIND;
export const isHttpModuleTab = (tab: BaseTab): tab is HttpModuleTab => isHttpTab(tab) || isWebSocketTab(tab) || isScenarioTab(tab);

export function createWebSocketTab(draft?: Partial<WebSocketDraft>, title: string | null = null): WebSocketTab {
  return {
    kind: WEBSOCKET_KIND,
    id: newId(),
    title,
    draft: createWebSocketDraft(draft),
    status: 'closed',
    connectionId: null,
    entries: [],
  };
}

/** Open connections, by tab id (closed when the tab closes). */
export const openSockets = new Map<string, AbortController>();

const webSocketKind: TabKindDefinition<WebSocketTab> = {
  kind: WEBSOCKET_KIND,
  serialize: (tab) => ({ kind: tab.kind, id: tab.id, title: tab.title, draft: tab.draft, pinned: tab.pinned }),
  revive: (stored) => ({
    ...createWebSocketTab(stored.draft as Partial<WebSocketDraft>, typeof stored.title === 'string' ? stored.title : null),
    id: typeof stored.id === 'string' ? stored.id : newId(),
    pinned: stored.pinned === true,
  }),
  detachBlocker: (tab) => (tab.status !== 'closed' ? 'Disconnect before moving the connection to another window.' : null),
  isBlank: (tab) => !tab.draft.url.trim() && !tab.draft.message,
  dispose: (tab) => {
    openSockets.get(tab.id)?.abort();
    openSockets.delete(tab.id);
  },
};

// ---------------------------------------------------------------------------
// Test scenarios
// ---------------------------------------------------------------------------

export const SCENARIO_KIND = 'http:scenario';

export type ScenarioSection = 'steps' | 'variables' | 'data' | 'settings' | 'runs';

export interface ScenarioTab extends BaseTab {
  kind: typeof SCENARIO_KIND;
  scenarioId: string;
  name: string;
  definition: ScenarioDefinition;
  /** Name and definition as last saved (JSON), to tell unsaved changes. */
  snapshot: string;
  section: ScenarioSection;
  /** The step shown in the editor. */
  selectedStepId: string | null;
  /** The run shown (memory only): the one going on or the last one, or a saved one. */
  running: boolean;
  results: ScenarioStepResult[];
  summary: ScenarioSummary | null;
  /** Saved run being shown (null: the run started in this tab). */
  viewedRun: HttpScenarioRunSummary | null;
  runError: string | null;
  /** When the run shown started (ISO) and its environment, for exports. */
  runStartedAt: string | null;
  runEnvironment: string | null;
}

export const scenarioSnapshot = (name: string, definition: ScenarioDefinition) => JSON.stringify({ name: name.trim(), definition: definitionJson(definition) });

export const isScenarioTab = (tab: BaseTab): tab is ScenarioTab => tab.kind === SCENARIO_KIND;

/** The scenario tab has changes that are not saved. */
export const isScenarioDirty = (tab: ScenarioTab) => scenarioSnapshot(tab.name, tab.definition) !== tab.snapshot;

export function createScenarioTab(scenario: Pick<HttpScenario, 'id' | 'name' | 'definition'>): ScenarioTab {
  const definition = createDefinition(scenario.definition);
  return {
    kind: SCENARIO_KIND,
    id: newId(),
    scenarioId: scenario.id,
    name: scenario.name,
    definition,
    snapshot: scenarioSnapshot(scenario.name, definition),
    section: 'steps',
    selectedStepId: definition.steps[0]?.id ?? null,
    running: false,
    results: [],
    summary: null,
    viewedRun: null,
    runError: null,
    runStartedAt: null,
    runEnvironment: null,
  };
}

/** Scenario runs going on, by tab id (stopped when the tab closes). */
export const runningScenarios = new Map<string, AbortController>();

const scenarioKind: TabKindDefinition<ScenarioTab> = {
  kind: SCENARIO_KIND,
  serialize: (tab) => ({
    kind: tab.kind,
    id: tab.id,
    scenarioId: tab.scenarioId,
    name: tab.name,
    definition: definitionJson(tab.definition),
    snapshot: tab.snapshot,
    section: tab.section,
    pinned: tab.pinned,
  }),
  revive: (stored) => {
    const tab = createScenarioTab({
      id: typeof stored.scenarioId === 'string' ? stored.scenarioId : '',
      name: typeof stored.name === 'string' ? stored.name : 'Scenario',
      definition: (stored.definition ?? {}) as Record<string, unknown>,
    });
    return {
      ...tab,
      id: typeof stored.id === 'string' ? stored.id : newId(),
      snapshot: typeof stored.snapshot === 'string' ? stored.snapshot : tab.snapshot,
      section: (['steps', 'variables', 'data', 'settings', 'runs'] as const).find((section) => section === stored.section) ?? 'steps',
      pinned: stored.pinned === true,
    };
  },
  detachBlocker: (tab) => (tab.running ? 'Stop the run before moving the scenario to another window.' : null),
  isBlank: () => false,
  dispose: (tab) => {
    runningScenarios.get(tab.id)?.abort();
    runningScenarios.delete(tab.id);
  },
};

export const httpModuleTabKinds = [...httpTabKinds, webSocketKind, scenarioKind] as Array<TabKindDefinition<HttpModuleTab>>;
