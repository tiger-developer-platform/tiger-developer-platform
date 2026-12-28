import type {
  MigrationDefinition,
  MigrationEndpoint,
  MigrationPreview,
  MigrationRun,
  MigrationRunSummary,
  MigrationTable,
  MigrationTablePlan,
  PlanMigrationPayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../../core/api/client';

export const migrationsApi = {
  plan: (payload: PlanMigrationPayload) => request<MigrationTablePlan[]>('/migrations/plan', { method: 'POST', ...jsonBody(payload) }),
  /** CREATE TABLE of the target for the table's columns. */
  ddl: (endpoint: MigrationEndpoint, table: MigrationTable) => request<{ ddl: string }>('/migrations/ddl', { method: 'POST', ...jsonBody({ endpoint, table }) }),
  preview: (endpoint: MigrationEndpoint, table: MigrationTable, count: boolean) =>
    request<MigrationPreview>('/migrations/preview', { method: 'POST', ...jsonBody({ endpoint, table, count }) }),
  runs: () => request<MigrationRunSummary[]>('/migrations/runs'),
  start: (definition: MigrationDefinition) => request<MigrationRun>('/migrations/runs', { method: 'POST', ...jsonBody(definition) }),
  run: (id: string) => request<MigrationRun>(`/migrations/runs/${id}`),
  stop: (id: string) => request<MigrationRun>(`/migrations/runs/${id}/stop`, { method: 'POST' }),
  resume: (id: string) => request<MigrationRun>(`/migrations/runs/${id}/resume`, { method: 'POST' }),
  remove: (id: string) => request<void>(`/migrations/runs/${id}`, { method: 'DELETE' }),
};
