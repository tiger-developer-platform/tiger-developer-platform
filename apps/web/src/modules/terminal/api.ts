import type { OpenTerminalPayload, RunningTerminal, TerminalEvent, TerminalInfo, TerminalShells } from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestStream } from '../../core/api/client';

export const terminalApi = {
  shells: () => request<TerminalShells>('/terminals/shells'),
  running: () => request<RunningTerminal[]>('/terminals/running'),
  events: (onEvent: (event: TerminalEvent) => void | Promise<void>) => requestStream<TerminalEvent>('/terminals/events', {}, onEvent),
  open: (payload: OpenTerminalPayload) => request<TerminalInfo>('/terminals', { method: 'POST', ...jsonBody(payload) }),
  input: (id: string, data: string) => request<void>(`/terminals/${id}/input`, { method: 'POST', ...jsonBody({ data }) }),
  resize: (id: string, cols: number, rows: number) => request<void>(`/terminals/${id}/size`, { method: 'PUT', ...jsonBody({ cols, rows }) }),
  rename: (id: string, name: string) => request<TerminalInfo>(`/terminals/${id}/name`, { method: 'PUT', ...jsonBody({ name }) }),
  close: (id: string) => request<void>(`/terminals/${id}`, { method: 'DELETE' }),
};
