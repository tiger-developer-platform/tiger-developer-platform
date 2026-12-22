import type { AiFixRequestPayload, AiModel, AiRequestFix, AiSettings, SaveAiSettingsPayload } from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../api/client';

export const aiApi = {
  settings: () => request<AiSettings>('/ai/settings'),
  saveSettings: (payload: SaveAiSettingsPayload) => request<AiSettings>('/ai/settings', { method: 'PUT', ...jsonBody(payload) }),
  /** Models of the provider in `payload`, read with the typed key, else the saved one. */
  models: (payload: SaveAiSettingsPayload) => request<AiModel[]>('/ai/models', { method: 'POST', ...jsonBody(payload) }),
  /** Tries the key (the typed one, else the saved one) and the model; saves nothing and costs nothing. */
  test: (payload: SaveAiSettingsPayload) => request<void>('/ai/test', { method: 'POST', ...jsonBody(payload) }),
  /** Explains a failed request from a report whose secrets are already hidden. */
  fixRequest: (payload: AiFixRequestPayload, signal: AbortSignal) => request<AiRequestFix>('/ai/fix-request', { method: 'POST', ...jsonBody(payload), signal }),
};
