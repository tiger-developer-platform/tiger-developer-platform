import type {
  CreateHttpNodePayload,
  HttpCollection,
  HttpCollectionNode,
  HttpCaCertificate,
  HttpClientCertificate,
  HttpCollectionsTree,
  HttpEnvironment,
  HttpOAuthAuthorization,
  HttpOAuthRequest,
  HttpOAuthTokenStatus,
  HttpProxySettings,
  SaveHttpProxyPayload,
  ImportHttpCollectionPayload,
  SaveHttpCaCertificatePayload,
  SaveHttpClientCertificatePayload,
  HttpSendRequest,
  HttpSendResponse,
  MoveHttpNodePayload,
  UpdateHttpCollectionSettingsPayload,
  SaveHttpEnvironmentPayload,
  UpdateHttpNodePayload,
  HttpWebSocketConnect,
  HttpWebSocketEvent,
  HttpWebSocketMessage,
  HttpScenario,
  HttpScenarioRun,
  HttpScenarioRunSummary,
  SaveHttpScenarioPayload,
  SaveHttpScenarioRunPayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestStream } from '../../core/api/client';

export const httpApi = {
  /** Sends the request through the local service (no CORS limits). */
  send: (payload: HttpSendRequest, signal?: AbortSignal) =>
    request<HttpSendResponse>('/http/send', { method: 'POST', ...jsonBody(payload), signal }),

  scenarios: () => request<HttpScenario[]>('/http/scenarios'),
  createScenario: (payload: SaveHttpScenarioPayload) =>
    request<HttpScenario>('/http/scenarios', { method: 'POST', ...jsonBody(payload) }),
  updateScenario: (id: string, payload: SaveHttpScenarioPayload) =>
    request<HttpScenario>(`/http/scenarios/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  deleteScenario: (id: string) => request<void>(`/http/scenarios/${id}`, { method: 'DELETE' }),
  scenarioRuns: (id: string) => request<HttpScenarioRunSummary[]>(`/http/scenarios/${id}/runs`),
  scenarioRun: (id: string, runId: string) => request<HttpScenarioRun>(`/http/scenarios/${id}/runs/${runId}`),
  addScenarioRun: (id: string, payload: SaveHttpScenarioRunPayload) =>
    request<HttpScenarioRunSummary>(`/http/scenarios/${id}/runs`, { method: 'POST', ...jsonBody(payload) }),
  clearScenarioRuns: (id: string) => request<void>(`/http/scenarios/${id}/runs`, { method: 'DELETE' }),

  collections: () => request<HttpCollectionsTree>('/http/collections'),
  createCollection: (name: string) =>
    request<HttpCollection>('/http/collections', { method: 'POST', ...jsonBody({ name }) }),
  importCollection: (payload: ImportHttpCollectionPayload) =>
    request<HttpCollection>('/http/collections/import', { method: 'POST', ...jsonBody(payload) }),
  renameCollection: (id: string, name: string) =>
    request<HttpCollection>(`/http/collections/${id}`, { method: 'PATCH', ...jsonBody({ name }) }),
  updateCollectionSettings: (id: string, payload: UpdateHttpCollectionSettingsPayload) =>
    request<HttpCollection>(`/http/collections/${id}/settings`, { method: 'PUT', ...jsonBody(payload) }),
  deleteCollection: (id: string) => request<void>(`/http/collections/${id}`, { method: 'DELETE' }),

  createNode: (payload: CreateHttpNodePayload) =>
    request<HttpCollectionNode>('/http/nodes', { method: 'POST', ...jsonBody(payload) }),
  updateNode: (id: string, payload: UpdateHttpNodePayload) =>
    request<HttpCollectionNode>(`/http/nodes/${id}`, { method: 'PATCH', ...jsonBody(payload) }),
  moveNode: (id: string, payload: MoveHttpNodePayload) =>
    request<HttpCollectionNode>(`/http/nodes/${id}/move`, { method: 'POST', ...jsonBody(payload) }),
  duplicateNode: (id: string) => request<HttpCollectionNode>(`/http/nodes/${id}/duplicate`, { method: 'POST' }),
  deleteNode: (id: string) => request<void>(`/http/nodes/${id}`, { method: 'DELETE' }),

  environments: () => request<HttpEnvironment[]>('/http/environments'),
  createEnvironment: (payload: SaveHttpEnvironmentPayload) =>
    request<HttpEnvironment>('/http/environments', { method: 'POST', ...jsonBody(payload) }),
  updateEnvironment: (id: string, payload: SaveHttpEnvironmentPayload) =>
    request<HttpEnvironment>(`/http/environments/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  deleteEnvironment: (id: string) => request<void>(`/http/environments/${id}`, { method: 'DELETE' }),

  // OAuth 2.0: tokens stay in the service; these return their status only.
  oauthStatus: (payload: HttpOAuthRequest) =>
    request<HttpOAuthTokenStatus>('/http/oauth/status', { method: 'POST', ...jsonBody(payload) }),
  oauthToken: (payload: HttpOAuthRequest) =>
    request<HttpOAuthTokenStatus>('/http/oauth/token', { method: 'POST', ...jsonBody(payload) }),
  oauthRefresh: (payload: HttpOAuthRequest) =>
    request<HttpOAuthTokenStatus>('/http/oauth/refresh', { method: 'POST', ...jsonBody(payload) }),
  oauthAuthorize: (payload: HttpOAuthRequest) =>
    request<HttpOAuthAuthorization>('/http/oauth/authorize', { method: 'POST', ...jsonBody(payload) }),
  /** Resolves when the browser sign-in is finished (up to 5 minutes). */
  oauthWait: (flowId: string, signal?: AbortSignal) =>
    request<HttpOAuthTokenStatus>(`/http/oauth/authorize/${flowId}/wait`, { method: 'POST', signal }),
  oauthCancel: (flowId: string) => request<void>(`/http/oauth/authorize/${flowId}`, { method: 'DELETE' }),
  oauthClear: (owner: string) => request<void>(`/http/oauth/tokens/${owner}`, { method: 'DELETE' }),
  oauthMove: (from: string, to: string) =>
    request<void>('/http/oauth/tokens/move', { method: 'POST', ...jsonBody({ from, to }) }),

  certificates: () => request<HttpClientCertificate[]>('/http/certificates'),
  createCertificate: (payload: SaveHttpClientCertificatePayload) =>
    request<HttpClientCertificate>('/http/certificates', { method: 'POST', ...jsonBody(payload) }),
  updateCertificate: (id: string, payload: SaveHttpClientCertificatePayload) =>
    request<HttpClientCertificate>(`/http/certificates/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  deleteCertificate: (id: string) => request<void>(`/http/certificates/${id}`, { method: 'DELETE' }),
  /** The certificate a request to this URL would use. */
  certificateFor: (url: string) =>
    request<{ certificate: HttpClientCertificate | null }>('/http/certificates/match', { method: 'POST', ...jsonBody({ url }) }),

  caCertificates: () => request<HttpCaCertificate[]>('/http/certificates/ca'),
  createCaCertificate: (payload: SaveHttpCaCertificatePayload) =>
    request<HttpCaCertificate>('/http/certificates/ca', { method: 'POST', ...jsonBody(payload) }),
  updateCaCertificate: (id: string, payload: SaveHttpCaCertificatePayload) =>
    request<HttpCaCertificate>(`/http/certificates/ca/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  deleteCaCertificate: (id: string) => request<void>(`/http/certificates/ca/${id}`, { method: 'DELETE' }),

  proxy: () => request<HttpProxySettings>('/http/proxy'),
  saveProxy: (payload: SaveHttpProxyPayload) => request<HttpProxySettings>('/http/proxy', { method: 'PUT', ...jsonBody(payload) }),

  /** Opens a WebSocket connection; resolves when it closes. Aborting the signal closes it. */
  connectWebSocket: (payload: HttpWebSocketConnect, onEvent: (event: HttpWebSocketEvent) => void, signal: AbortSignal) =>
    requestStream<HttpWebSocketEvent>('/http/websocket', { method: 'POST', ...jsonBody(payload), signal }, onEvent),
  sendWebSocket: (id: string, message: HttpWebSocketMessage) =>
    request<void>(`/http/websocket/${id}/send`, { method: 'POST', ...jsonBody(message) }),
  closeWebSocket: (id: string) => request<void>(`/http/websocket/${id}/close`, { method: 'POST', ...jsonBody({}) }),
};
