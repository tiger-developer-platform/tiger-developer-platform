import type { HttpSendResponse } from '@tiger-developer-platform/contracts';

import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import { createRequest, newId, type HttpRequestDraft } from './lib/request';
import type { GraphqlSchema } from './lib/graphql';
import { createWebSocketDraft, type WebSocketDraft, type WebSocketEntry } from './lib/websocket';
import type { ExtractResult, TestResult } from './lib/tests';
import type { ScriptLog } from './lib/script';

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
  /** The saved request the tab edits (null: not saved in a collection). */
  saved: SavedLink | null;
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
  };
}

/** Requests on their way, by tab id (cancelled when the tab closes). */
export const inFlight = new Map<string, AbortController>();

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
    detachBlocker: (tab) => (tab.sending ? 'Wait for the request to finish before moving it to another window.' : null),
    isBlank: (tab) => !tab.saved && !tab.request.url.trim() && !tab.request.body && !tab.request.graphql.query.trim(),
    dispose: (tab) => {
      inFlight.get(tab.id)?.abort();
      inFlight.delete(tab.id);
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
export type HttpModuleTab = HttpTab | WebSocketTab;

export const isWebSocketTab = (tab: BaseTab): tab is WebSocketTab => tab.kind === WEBSOCKET_KIND;
export const isHttpModuleTab = (tab: BaseTab): tab is HttpModuleTab => isHttpTab(tab) || isWebSocketTab(tab);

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

export const httpModuleTabKinds = [...httpTabKinds, webSocketKind] as Array<TabKindDefinition<HttpModuleTab>>;
