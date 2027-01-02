import type { CollectionScope, CreateCollectionPayload, ItemCollection, UpdateCollectionPayload } from '@tiger-developer-platform/contracts';

import { jsonBody, request } from './client';

const root = (scope: CollectionScope) => `/item-collections/${scope}`;

export const itemCollectionsApi = {
  list: (scope: CollectionScope) => request<ItemCollection[]>(root(scope)),
  create: (scope: CollectionScope, payload: CreateCollectionPayload) => request<ItemCollection>(root(scope), { method: 'POST', ...jsonBody(payload) }),
  update: (scope: CollectionScope, id: string, payload: UpdateCollectionPayload) => request<ItemCollection>(`${root(scope)}/${id}`, { method: 'PATCH', ...jsonBody(payload) }),
  /** What is in it stays, in no collection. */
  remove: (scope: CollectionScope, id: string) => request<void>(`${root(scope)}/${id}`, { method: 'DELETE' }),
};
