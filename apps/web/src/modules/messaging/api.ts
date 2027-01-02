import type {
  CreateMessagingDestinationPayload,
  MessagingConnection,
  MessagingDestination,
  MessagingDestinationDetail,
  MessagingGroup,
  MessagingMessage,
  MessagingServerInfo,
  MessagingTailEvent,
  ReadMessagesPayload,
  ReadMessagesResult,
  SaveMessagingConnectionPayload,
  SendMessagesPayload,
  SendMessagesResult,
  TailMessagesPayload,
  TestMessagingConnectionPayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestStream } from '../../core/api/client';

const ROOT = '/messaging/connections';
const query = (values: Record<string, string>) => `?${new URLSearchParams(values)}`;

export const messagingApi = {
  connections: () => request<MessagingConnection[]>(ROOT),
  create: (payload: SaveMessagingConnectionPayload) => request<MessagingConnection>(ROOT, { method: 'POST', ...jsonBody(payload) }),
  update: (id: string, payload: SaveMessagingConnectionPayload) => request<MessagingConnection>(`${ROOT}/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  move: (id: string, collectionId: string | null) => request<MessagingConnection>(`${ROOT}/${id}/collection`, { method: 'PUT', ...jsonBody({ collectionId }) }),
  remove: (id: string) => request<void>(`${ROOT}/${id}`, { method: 'DELETE' }),
  test: (payload: TestMessagingConnectionPayload) => request<MessagingServerInfo>(`${ROOT}/test`, { method: 'POST', ...jsonBody(payload) }),
  destinations: (id: string) => request<MessagingDestination[]>(`${ROOT}/${id}/destinations`),
  createDestination: (id: string, payload: CreateMessagingDestinationPayload) => request<void>(`${ROOT}/${id}/destinations`, { method: 'POST', ...jsonBody(payload) }),
  destination: (id: string, name: string) => request<MessagingDestinationDetail>(`${ROOT}/${id}/destination${query({ name })}`),
  /** With a destination only the groups that read it. */
  groups: (id: string, destination?: string) => request<MessagingGroup[]>(`${ROOT}/${id}/groups${destination === undefined ? '' : query({ destination })}`),
  read: (id: string, payload: ReadMessagesPayload, signal: AbortSignal) => request<ReadMessagesResult>(`${ROOT}/${id}/read`, { method: 'POST', signal, ...jsonBody(payload) }),
  /** The whole message; lists have only the beginning of long ones. */
  message: (id: string, name: string, message: string) => request<MessagingMessage>(`${ROOT}/${id}/message${query({ name, message })}`),
  /** New messages until the signal is aborted. */
  tail: (id: string, payload: TailMessagesPayload, onEvent: (event: MessagingTailEvent) => void, signal: AbortSignal) =>
    requestStream<MessagingTailEvent>(`${ROOT}/${id}/tail`, { method: 'POST', signal, ...jsonBody(payload) }, onEvent),
  send: (id: string, payload: SendMessagesPayload) => request<SendMessagesResult>(`${ROOT}/${id}/send`, { method: 'POST', ...jsonBody(payload) }),
};
