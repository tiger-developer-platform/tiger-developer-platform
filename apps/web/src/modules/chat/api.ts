import type { AiChat, AiChatDetail, AiChatEvent, AiToolDecision, SendAiChatPayload } from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestStream } from '../../core/api/client';

export const chatApi = {
  /** The chats, last used first; with a query those that have its words. */
  list: (query = '') => request<AiChat[]>(`/ai/chats${query ? `?${new URLSearchParams({ q: query })}` : ''}`),
  get: (id: string) => request<AiChatDetail>(`/ai/chats/${id}`),
  rename: (id: string, title: string) => request<AiChat>(`/ai/chats/${id}`, { method: 'PATCH', ...jsonBody({ title }) }),
  remove: (id: string) => request<void>(`/ai/chats/${id}`, { method: 'DELETE' }),
  send: (id: string, payload: SendAiChatPayload, onEvent: (event: AiChatEvent) => void) =>
    requestStream<AiChatEvent>(`/ai/chats/${id}/messages`, { method: 'POST', ...jsonBody(payload) }, onEvent),
  stop: (id: string) => request<void>(`/ai/chats/${id}/stop`, { method: 'POST' }),
  /** Answers a tool call that waits for the user. */
  decide: (id: string, callId: string, decision: AiToolDecision) => request<void>(`/ai/chats/${id}/tools/${callId}`, { method: 'POST', ...jsonBody({ decision }) }),
};
