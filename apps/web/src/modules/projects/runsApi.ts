import type { ActiveRun, RunConfiguration, RunConfigurationPayload, RunTarget, RunType, Toolchain, ToolchainReleases, Toolchains } from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../core/api/client';

const ROOT = '/runs';
const toolchains = (type: string) => `${ROOT}/toolchains/${encodeURIComponent(type)}`;

export const runsApi = {
  types: () => request<RunType[]>(`${ROOT}/types`),
  targets: (projectId: string, type: string, path?: string) => request<RunTarget[]>(`${ROOT}/targets?${new URLSearchParams({ projectId, type, ...(path && { path }) })}`),
  active: () => request<ActiveRun[]>(`${ROOT}/active`),
  list: () => request<RunConfiguration[]>(`${ROOT}/configurations`),
  create: (payload: RunConfigurationPayload) => request<RunConfiguration>(`${ROOT}/configurations`, { method: 'POST', ...jsonBody(payload) }),
  update: (id: string, payload: RunConfigurationPayload) => request<RunConfiguration>(`${ROOT}/configurations/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  remove: (id: string) => request<void>(`${ROOT}/configurations/${id}`, { method: 'DELETE' }),
  start: (id: string) => request<ActiveRun>(`${ROOT}/configurations/${id}/start`, { method: 'POST' }),
  stop: (id: string) => request<void>(`${ROOT}/configurations/${id}/stop`, { method: 'POST' }),
  toolchains: (type: string) => request<Toolchains>(toolchains(type)),
  releases: (type: string) => request<ToolchainReleases>(`${toolchains(type)}/releases`),
  checkToolchain: (type: string, home: string) => request<Toolchain>(`${toolchains(type)}/check`, { method: 'POST', ...jsonBody({ home }) }),
  deleteToolchain: (type: string, home: string) => request<void>(`${toolchains(type)}/delete`, { method: 'POST', ...jsonBody({ home }) }),
  download: (type: string, release: string) => request<void>(`${toolchains(type)}/releases/${release}`, { method: 'POST' }),
  cancelDownload: (type: string, release: string) => request<void>(`${toolchains(type)}/releases/${release}`, { method: 'DELETE' }),
};
