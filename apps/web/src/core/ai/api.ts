import type { AiFixRequestPayload, AiModel, AiRequestFix, AiSettings, CopilotDownloadPayload, CopilotSignInPayload, CopilotStatus, McpServer, McpToolPolicy, SaveAiSettingsPayload, SaveMcpServerPayload } from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../api/client';

export const aiApi = {
  settings: () => request<AiSettings>('/ai/settings'),
  saveSettings: (payload: SaveAiSettingsPayload) => request<AiSettings>('/ai/settings', { method: 'PUT', ...jsonBody(payload) }),
  /** Models of the provider in `payload`, read with the typed key, else the saved one. */
  models: (payload: SaveAiSettingsPayload) => request<AiModel[]>('/ai/models', { method: 'POST', ...jsonBody(payload) }),
  /** Tries the key (the typed one, else the saved one) and the model; saves nothing and costs nothing. */
  test: (payload: SaveAiSettingsPayload) => request<void>('/ai/test', { method: 'POST', ...jsonBody(payload) }),
  copilot: {
    status: () => request<CopilotStatus>('/ai/copilot'),
    download: (payload: CopilotDownloadPayload) => request<CopilotStatus>('/ai/copilot/download', { method: 'POST', ...jsonBody(payload) }),
    cancelDownload: () => request<CopilotStatus>('/ai/copilot/download', { method: 'DELETE' }),
    removeRuntime: () => request<CopilotStatus>('/ai/copilot/runtime', { method: 'DELETE' }),
    signIn: (payload: CopilotSignInPayload) => request<CopilotStatus>('/ai/copilot/sign-in', { method: 'POST', ...jsonBody(payload) }),
    cancelSignIn: () => request<CopilotStatus>('/ai/copilot/sign-in', { method: 'DELETE' }),
    signOut: () => request<CopilotStatus>('/ai/copilot/sign-out', { method: 'POST' }),
  },
  /** Explains a failed request from a report whose secrets are already hidden. */
  fixRequest: (payload: AiFixRequestPayload, signal: AbortSignal) => request<AiRequestFix>('/ai/fix-request', { method: 'POST', ...jsonBody(payload), signal }),
};

/** MCP servers whose tools AI Chat can use. */
export const mcpApi = {
  list: () => request<McpServer[]>('/ai/mcp'),
  create: (payload: SaveMcpServerPayload) => request<McpServer>('/ai/mcp', { method: 'POST', ...jsonBody(payload) }),
  update: (id: string, { name, transport, command, args, url, values, enabled }: SaveMcpServerPayload) =>
    request<McpServer>(`/ai/mcp/${id}`, { method: 'PUT', ...jsonBody({ name, transport, command, args, url, values, enabled }) }),
  remove: (id: string) => request<void>(`/ai/mcp/${id}`, { method: 'DELETE' }),
  /** Starts or reaches the server and reads its tools; rejects with the reason when it fails. */
  connect: (id: string) => request<McpServer>(`/ai/mcp/${id}/connect`, { method: 'POST' }),
  setPolicy: (id: string, tool: string, policy: McpToolPolicy) => request<McpServer>(`/ai/mcp/${id}/policy`, { method: 'PUT', ...jsonBody({ tool, policy }) }),
};
