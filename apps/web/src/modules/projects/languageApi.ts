import type { LanguageEvent, LanguageMessage, LanguageServerRef, LanguageServerType, LanguageSource } from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestStream } from '../../core/api/client';

const post = <T>(path: string, payload: unknown) => request<T>(`/language/${path}`, { method: 'POST', ...jsonBody(payload) });

export const languageApi = {
  types: () => request<LanguageServerType[]>('/language/types'),
  /** Stays open for as long as the window uses a server. */
  events: (window: string, signal: AbortSignal, onEvent: (event: LanguageEvent) => void) => requestStream<LanguageEvent>(`/language/events?window=${window}`, { signal }, onEvent),
  connect: (window: string, server: LanguageServerRef) => post<{ rootUri: string }>('connect', { window, ...server }),
  disconnect: (window: string, server: LanguageServerRef) => post<void>('disconnect', { window, ...server }),
  send: (window: string, server: LanguageServerRef, messages: LanguageMessage[]) => post<void>('messages', { window, ...server, messages }),
  restart: (server: LanguageServerRef) => post<void>('restart', server),
  source: (server: LanguageServerRef, uri: string) => post<LanguageSource>('source', { ...server, uri }),
};
