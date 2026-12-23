import type { AiChatAttachment, ConnectionProfile, DatabaseTable } from '@tiger-developer-platform/contracts';

import { connectionsApi } from '../api/connections';
import { schemaAttachment } from './chatAttachments';

export { queryAttachment } from './chatAttachments';

/** Reads the structure of one table for the AI chat. */
export async function tableToChat(connection: ConnectionProfile, schema: string, { name, type }: Pick<DatabaseTable, 'name' | 'type'>): Promise<AiChatAttachment> {
  const [{ columns }, details] = await Promise.all([
    connectionsApi.getColumns(connection.id, schema, name),
    // Views have none in some databases; the columns are enough then.
    connectionsApi.getTableDetails(connection.id, schema, name).catch(() => null),
  ]);
  return schemaAttachment(connection, schema, name, [{ name, type, columns, indexes: details?.indexes ?? null }], details?.foreignKeys ?? []);
}

/** Reads the structure of all tables of a schema for the AI chat. */
export async function schemaToChat(connection: ConnectionProfile, schema: string): Promise<AiChatAttachment> {
  const { tables, foreignKeys, truncated } = await connectionsApi.getSchemaSnapshot(connection.id, schema);
  return schemaAttachment(connection, schema, `Schema ${schema}`, tables, foreignKeys, truncated);
}
