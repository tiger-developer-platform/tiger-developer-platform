import type {
  ApiMessage,
  ConnectionCollection,
  CreateCollectionPayload,
  UpdateCollectionPayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../../core/api/client';

export const collectionsApi = {
  findAll: () => request<ConnectionCollection[]>('/collections'),

  create: (payload: CreateCollectionPayload) =>
    request<ConnectionCollection>('/collections', {
      method: 'POST',
      ...jsonBody(payload),
    }),

  update: (id: string, payload: UpdateCollectionPayload) =>
    request<ConnectionCollection>(`/collections/${id}`, {
      method: 'PATCH',
      ...jsonBody(payload),
    }),

  remove: (id: string) =>
    request<ApiMessage>(`/collections/${id}`, { method: 'DELETE' }),
};
