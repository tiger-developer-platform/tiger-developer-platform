import type { AiChatTool } from '../ai-client';

/** A tool as a server lists it. */
export interface ServerTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean };
}

/** A tool offered to the model, with where it came from. */
export interface OfferedTool extends AiChatTool {
  serverId: string;
  server: string;
  tool: string;
  /** The server says that it only reads. */
  reads: boolean;
}

/** Longest result given to the model; the rest is cut. */
export const RESULT_LIMIT = 60_000;
/** The limit of all providers' tool names. */
const NAME_LIMIT = 64;
const DESCRIPTION_LIMIT = 4000;

const plain = (text: string) => text.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');

/** The tools of several servers under names that every provider takes and that do not clash. */
export function offerTools(servers: Array<{ id: string; name: string; tools: ServerTool[] }>): OfferedTool[] {
  const used = new Set<string>();
  return servers.flatMap(({ id, name, tools }) =>
    tools.map((tool) => {
      const base = `${plain(name).slice(0, 20) || 'mcp'}__${plain(tool.name) || 'tool'}`;
      let offered = base.slice(0, NAME_LIMIT);
      for (let number = 2; used.has(offered); number++) offered = `${base.slice(0, NAME_LIMIT - 4)}_${number}`;
      used.add(offered);
      return {
        name: offered,
        description: (tool.description || tool.title || tool.name).slice(0, DESCRIPTION_LIMIT),
        schema: schemaOf(tool.inputSchema),
        serverId: id,
        server: name,
        tool: tool.name,
        reads: tool.annotations?.readOnlyHint === true,
      };
    }),
  );
}

/** Providers take an object schema, without these at its top. */
function schemaOf(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _dialect, oneOf: _oneOf, anyOf: _anyOf, allOf: _allOf, ...rest } = schema;
  return { ...rest, type: 'object', properties: rest.properties ?? {} };
}

const record = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {});

/** The result of a call as text; other content is only named. */
export function resultText(result: unknown): string {
  const { content, structuredContent } = record(result);
  const parts = (Array.isArray(content) ? content : []).map(record).map((part) => {
    if (part.type === 'text') return String(part.text ?? '');
    if (part.type === 'resource_link') return `[${String(part.name ?? 'Resource')}](${String(part.uri)})`;
    if (part.type === 'resource') {
      const { text, uri } = record(part.resource);
      return typeof text === 'string' ? text : `[File not shown: ${String(uri)}]`;
    }
    return `[${String(part.type)} not shown]`;
  });
  const text = parts.join('\n\n') || (structuredContent ? JSON.stringify(structuredContent, null, 2) : '');
  return text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}\n\n[Cut: ${text.length - RESULT_LIMIT} more characters]` : text;
}
