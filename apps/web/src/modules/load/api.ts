import type {
  HttpCollection,
  HttpCollectionsTree,
  HttpEnvironment,
  HttpScenario,
  ImportHttpCollectionPayload,
  LoadPlan,
  LoadRunDetail,
  LoadRunSummary,
  SaveHttpScenarioPayload,
  SaveLoadPlanPayload,
  StartLoadRunPayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../core/api/client';

export const loadApi = {
  plans: () => request<LoadPlan[]>('/load/plans'),
  createPlan: (payload: SaveLoadPlanPayload) => request<LoadPlan>('/load/plans', { method: 'POST', ...jsonBody(payload) }),
  updatePlan: (id: string, payload: SaveLoadPlanPayload) => request<LoadPlan>(`/load/plans/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  deletePlan: (id: string) => request<void>(`/load/plans/${id}`, { method: 'DELETE' }),
  planRuns: (id: string) => request<LoadRunSummary[]>(`/load/plans/${id}/runs`),
  deleteRun: (planId: string, runId: string) => request<void>(`/load/plans/${planId}/runs/${runId}`, { method: 'DELETE' }),

  start: (payload: StartLoadRunPayload) => request<LoadRunDetail>('/load/runs', { method: 'POST', ...jsonBody(payload) }),
  active: () => request<LoadRunSummary[]>('/load/runs/active'),
  /** A run; `after` leaves out the seconds already received. */
  run: (id: string, after = 0) => request<LoadRunDetail>(`/load/runs/${id}${after ? `?after=${after}` : ''}`),
  stop: (id: string) => request<void>(`/load/runs/${id}/stop`, { method: 'POST' }),

  // What a load test is made of: the HTTP client's scenarios, saved requests and environments.
  scenarios: () => request<HttpScenario[]>('/http/scenarios'),
  collections: () => request<HttpCollectionsTree>('/http/collections'),
  environments: () => request<HttpEnvironment[]>('/http/environments'),
  /** JMeter import: the requests become a collection and a scenario of the HTTP client. */
  importCollection: (payload: ImportHttpCollectionPayload) =>
    request<HttpCollection>('/http/collections/import', { method: 'POST', ...jsonBody(payload) }),
  createScenario: (payload: SaveHttpScenarioPayload) => request<HttpScenario>('/http/scenarios', { method: 'POST', ...jsonBody(payload) }),
};
