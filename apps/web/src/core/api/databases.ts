import type { ConnectionProfile, DatabaseSchemaObject, SchemasResponse, TablesResponse } from '@tiger-developer-platform/contracts';

import { request } from './client';

const enc = encodeURIComponent;

/** What more than one module reads of the saved connections and their databases. */
export const databasesApi = {
  connections: () => request<ConnectionProfile[]>('/connections'),
  schemas: (id: string) => request<SchemasResponse>(`/connections/${id}/schemas`),
  tables: (id: string, schema: string) => request<TablesResponse>(`/connections/${id}/schemas/${enc(schema)}/tables`),
  objects: (id: string, schema: string) => request<{ objects: DatabaseSchemaObject[] }>(`/connections/${id}/schemas/${enc(schema)}/objects`),
};

export interface SchemaRef {
  connectionId: string;
  schema: string;
}
