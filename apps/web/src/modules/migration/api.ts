import type {
  MigrationCheck,
  MigrationDefinition,
  MigrationEndpoint,
  MigrationFile,
  MigrationImportResult,
  MigrationMapping,
  MigrationMappingDetail,
  MigrationPreview,
  MigrationRun,
  MigrationRunSummary,
  MigrationTable,
  MigrationTablePlan,
  PlanMigrationPayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../core/api/client';

export const migrationsApi = {
  plan: (payload: PlanMigrationPayload) => request<MigrationTablePlan[]>('/migrations/plan', { method: 'POST', ...jsonBody(payload) }),
  /** CREATE TABLE of the target for the table's columns. */
  ddl: (endpoint: MigrationEndpoint, table: MigrationTable) => request<{ ddl: string }>('/migrations/ddl', { method: 'POST', ...jsonBody({ endpoint, table }) }),
  /** Runs the CREATE TABLE in the target. */
  create: (endpoint: MigrationEndpoint, table: MigrationTable) => request<void>('/migrations/create', { method: 'POST', ...jsonBody({ endpoint, table }) }),
  check: (source: MigrationEndpoint, target: MigrationEndpoint, table: MigrationTable) => request<MigrationCheck>('/migrations/check', { method: 'POST', ...jsonBody({ source, target, table }) }),
  preview: (source: MigrationEndpoint, target: MigrationEndpoint, table: MigrationTable, count: boolean) =>
    request<MigrationPreview>('/migrations/preview', { method: 'POST', ...jsonBody({ source, target, table, count }) }),
  export: (runs: string[], mappings: string[]) => request<MigrationFile>('/migrations/export', { method: 'POST', ...jsonBody({ runs, mappings }) }),
  import: (file: unknown) => request<MigrationImportResult>('/migrations/import', { method: 'POST', ...jsonBody({ file }) }),
  mappings: () => request<MigrationMapping[]>('/migrations/mappings'),
  mapping: (id: string) => request<MigrationMappingDetail>(`/migrations/mappings/${id}`),
  /** Kept under the definition's name; one with the same name is replaced. */
  saveMapping: (definition: MigrationDefinition) => request<MigrationMapping>('/migrations/mappings', { method: 'POST', ...jsonBody(definition) }),
  removeMapping: (id: string) => request<void>(`/migrations/mappings/${id}`, { method: 'DELETE' }),
  runs: () => request<MigrationRunSummary[]>('/migrations/runs'),
  start: (definition: MigrationDefinition) => request<MigrationRun>('/migrations/runs', { method: 'POST', ...jsonBody(definition) }),
  run: (id: string) => request<MigrationRun>(`/migrations/runs/${id}`),
  stop: (id: string) => request<MigrationRun>(`/migrations/runs/${id}/stop`, { method: 'POST' }),
  resume: (id: string) => request<MigrationRun>(`/migrations/runs/${id}/resume`, { method: 'POST' }),
  remove: (id: string) => request<void>(`/migrations/runs/${id}`, { method: 'DELETE' }),
};
