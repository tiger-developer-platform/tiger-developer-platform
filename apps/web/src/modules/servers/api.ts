import type { CreateServerPayload, ManagedServer, ServerLogPage, ServerProduct, ServerProgramSource, ServerVersions, UpdateServerPayload } from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../core/api/client';

const ROOT = '/servers';

export const serversApi = {
  list: () => request<ManagedServer[]>(ROOT),
  products: () => request<ServerProduct[]>(`${ROOT}/products`),
  versions: (product: string) => request<ServerVersions>(`${ROOT}/products/${product}/versions`),
  /** Saves it; installing and starting go on after the answer. */
  create: (payload: CreateServerPayload) => request<ManagedServer>(ROOT, { method: 'POST', ...jsonBody(payload) }),
  update: (id: string, payload: UpdateServerPayload) => request<ManagedServer>(`${ROOT}/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  /** Starts it with another program. */
  changeProgram: (id: string, source: ServerProgramSource) => request<ManagedServer>(`${ROOT}/${id}/program`, { method: 'PUT', ...jsonBody(source) }),
  move: (id: string, collectionId: string | null) => request<ManagedServer>(`${ROOT}/${id}/collection`, { method: 'PUT', ...jsonBody({ collectionId }) }),
  remove: (id: string) => request<void>(`${ROOT}/${id}`, { method: 'DELETE' }),
  start: (id: string) => request<void>(`${ROOT}/${id}/start`, { method: 'POST' }),
  stop: (id: string) => request<void>(`${ROOT}/${id}/stop`, { method: 'POST' }),
  restart: (id: string) => request<void>(`${ROOT}/${id}/restart`, { method: 'POST' }),
  log: (id: string, after: number, signal: AbortSignal) => request<ServerLogPage>(`${ROOT}/${id}/log?after=${after}`, { signal }),
  secret: async (id: string, name: string) => (await request<{ value: string }>(`${ROOT}/${id}/secrets/${encodeURIComponent(name)}`)).value,
};
