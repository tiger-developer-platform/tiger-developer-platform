import type { SaveMcpServerPayload } from '@tiger-developer-platform/contracts';

/**
 * Splits a command line into its parts. Quotes keep spaces together; a
 * backslash is an ordinary character, as in Windows paths.
 */
export function splitCommand(line: string): string[] {
  const parts: string[] = [];
  let part: string | null = null;
  let quote = '';
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = '';
      else part += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      part ??= '';
    } else if (/\s/.test(char)) {
      if (part !== null) parts.push(part);
      part = null;
    } else part = (part ?? '') + char;
  }
  if (quote) throw new Error(`A quote (${quote}) is not closed.`);
  if (part !== null) parts.push(part);
  return parts;
}

/** The command line that `splitCommand` reads as these parts. */
export const joinCommand = (parts: string[]): string =>
  parts
    .map((part) => {
      if (part && !/[\s"']/.test(part)) return part;
      if (!part.includes('"')) return `"${part}"`;
      return part
        .split('"')
        .map((piece) => (piece ? `"${piece}"` : ''))
        .join(`'"'`);
    })
    .join(' ');

const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Reads the JSON that MCP servers show in their instructions, as Claude Desktop, Cursor and VS Code use it. */
export function parseMcpConfig(json: string): SaveMcpServerPayload[] {
  let parsed: Record<string, unknown> | null;
  try {
    const trimmed = json.trim().replace(/,$/, '');
    // Often only the inner part is copied: "name": { … }
    parsed = record(JSON.parse(trimmed.startsWith('"') ? `{${trimmed}}` : trimmed));
  } catch {
    throw new Error('This is not valid JSON.');
  }
  const single = parsed && (parsed.command || parsed.url || parsed.serverUrl);
  const servers = single ? { [text(parsed!.name) || 'MCP server']: parsed } : (record(parsed?.mcpServers) ?? record(parsed?.servers) ?? record(record(parsed?.mcp)?.servers) ?? parsed ?? {});
  const found = Object.entries(servers).flatMap(([name, value]) => {
    const server = record(value);
    const command = text(server?.command);
    const url = text(server?.url) || text(server?.serverUrl);
    if (!server || (!command && !url)) return [];
    const values = Object.entries(record(command ? server.env : server.headers) ?? {}).map(([key, item]) => ({ name: key, value: String(item) }));
    const args = command && Array.isArray(server.args) ? server.args.map(String) : [];
    return [{ name, transport: command ? ('stdio' as const) : ('http' as const), command, args, url: command ? '' : url, values, enabled: server.disabled !== true }];
  });
  if (!found.length) throw new Error('No server with a "command" or a "url" was found in it.');
  return found;
}
