import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { BadGatewayException, BadRequestException, HttpException, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import type { McpServer, McpToolPolicy, SaveMcpServerPayload } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';
import * as os from 'node:os';
import { fetch as undiciFetch } from 'undici';

import { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpProxyService } from '../../http/proxy/http-proxy.service';
import { SecretVault } from '../../http/variables/secret-vault';
import { joinPaths, loginPath } from './login-path';
import { type OfferedTool, offerTools, resultText, type ServerTool } from './mcp-tools';

interface ServerRow {
  id: string;
  name: string;
  transport: McpServer['transport'];
  command: string;
  args_json: string;
  url: string;
  /** Encrypted JSON: environment variables or headers by name. */
  values_encrypted: string;
  policies_json: string;
  enabled: number;
}

interface Connection {
  client: Client;
  tools: ServerTool[];
  /** The server said that its tools changed. */
  stale: boolean;
  idle: NodeJS.Timeout | null;
}

/** npx and uvx download the server on its first start. */
const START_TIMEOUT_MS = 120_000;
const CONNECT_TIMEOUT_MS = 30_000;
/** Without a sign of progress. */
const CALL_TIMEOUT_MS = 5 * 60_000;
/** A server keeps running between questions, as some hold a state, but not forever. */
const IDLE_MS = 30 * 60_000;
/** The least any provider takes in one question is 128; some are left for the tools of the computer. */
export const MAX_TOOLS = 120;

/** Connections to the MCP servers the user set up, whose tools the AI chat can use. */
@Injectable()
export class McpService implements OnModuleDestroy {
  private readonly logger = new Logger(McpService.name);
  private readonly vault: SecretVault;
  private readonly connections = new Map<string, Promise<Connection>>();
  private readonly states = new Map<string, Pick<McpServer, 'state' | 'error' | 'tools'>>();

  constructor(
    private readonly storage: StorageService,
    private readonly proxy: HttpProxyService,
    credentials: CredentialService,
  ) {
    this.vault = new SecretVault(credentials);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((id) => this.disconnect(id)));
  }

  private get db() {
    return this.storage.getDatabase();
  }

  list(): McpServer[] {
    return (this.db.prepare('SELECT * FROM ai_mcp_servers ORDER BY name COLLATE NOCASE, id').all() as ServerRow[]).map((row) => this.toServer(row));
  }

  create(payload: SaveMcpServerPayload): McpServer {
    const id = randomUUID();
    this.write(id, payload, null);
    return this.get(id);
  }

  async update(id: string, payload: SaveMcpServerPayload): Promise<McpServer> {
    this.write(id, payload, this.row(id));
    await this.disconnect(id);
    this.states.delete(id);
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    this.db.prepare('DELETE FROM ai_mcp_servers WHERE id = ?').run(id);
    await this.disconnect(id);
    this.states.delete(id);
  }

  setPolicy(id: string, tool: string, policy: McpToolPolicy): McpServer {
    const policies = this.policiesOf(this.row(id));
    if (policy === 'ask') delete policies[tool];
    else policies[tool] = policy;
    this.db.prepare('UPDATE ai_mcp_servers SET policies_json = ? WHERE id = ?').run(JSON.stringify(policies), id);
    return this.get(id);
  }

  policy(id: string, tool: string): McpToolPolicy {
    const policies = this.policiesOf(this.row(id));
    return Object.hasOwn(policies, tool) ? policies[tool] : 'ask';
  }

  /** Connects anew and reads the tools. */
  async connect(id: string): Promise<McpServer> {
    this.row(id);
    await this.disconnect(id);
    await this.connection(id);
    return this.get(id);
  }

  /** The tools of these servers that are not turned off. Fails when a server cannot be reached. */
  async tools(ids: string[], signal: AbortSignal): Promise<OfferedTool[]> {
    const rows = [...new Set(ids)].map((id) => this.row(id)).filter((row) => row.enabled);
    const servers = await abortable(
      Promise.all(
        rows.map(async (row) => {
          const { tools } = await this.connection(row.id);
          const policies = this.policiesOf(row);
          return { id: row.id, name: row.name, tools: tools.filter((tool) => !Object.hasOwn(policies, tool.name) || policies[tool.name] !== 'off') };
        }),
      ),
      signal,
    );
    const offered = offerTools(servers);
    if (offered.length > MAX_TOOLS) {
      throw new BadRequestException(`The chosen MCP servers have ${offered.length} tools, and a question can have ${MAX_TOOLS}. Turn off servers for this chat, or tools in the MCP settings.`);
    }
    return offered;
  }

  async call(id: string, tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<{ text: string; failed: boolean }> {
    const run = async () => {
      const { client } = await this.connection(id);
      return client.callTool({ name: tool, arguments: input }, undefined, { signal, timeout: CALL_TIMEOUT_MS, resetTimeoutOnProgress: true, onprogress: () => undefined });
    };
    try {
      const result = await run().catch(async (error: unknown) => {
        // The server forgot the session, so it did not run the tool.
        if (!(error instanceof StreamableHTTPError) || error.code !== 404) throw error;
        await this.disconnect(id);
        return run();
      });
      return { text: resultText(result), failed: result.isError === true };
    } catch (error) {
      signal.throwIfAborted();
      return { text: messageOf(error), failed: true };
    }
  }

  // Connections

  private connection(id: string): Promise<Connection> {
    let connection = this.connections.get(id);
    if (!connection) {
      this.states.set(id, { state: 'connecting', error: null, tools: this.states.get(id)?.tools ?? [] });
      connection = this.open(id);
      this.connections.set(id, connection);
    }
    return this.use(id, connection);
  }

  private async use(id: string, pending: Promise<Connection>): Promise<Connection> {
    try {
      const connection = await pending;
      if (connection.stale) {
        connection.stale = false;
        connection.tools = await listTools(connection.client);
      }
      if (this.connections.get(id) === pending) this.states.set(id, { state: 'connected', error: null, tools: connection.tools.map(toTool) });
      if (connection.idle) clearTimeout(connection.idle);
      connection.idle = setTimeout(() => void this.disconnect(id), IDLE_MS);
      connection.idle.unref();
      return connection;
    } catch (error) {
      const readable = error instanceof HttpException ? error : new BadGatewayException(messageOf(error));
      if (this.connections.get(id) === pending) {
        this.connections.delete(id);
        this.states.set(id, { state: 'failed', error: readable.message, tools: [] });
      }
      throw readable;
    }
  }

  private async disconnect(id: string): Promise<void> {
    const pending = this.connections.get(id);
    if (!pending) return;
    this.connections.delete(id);
    this.states.set(id, { state: 'off', error: null, tools: this.states.get(id)?.tools ?? [] });
    const connection = await pending.catch(() => null);
    if (connection?.idle) clearTimeout(connection.idle);
    await connection?.client.close().catch((error: unknown) => this.logger.warn(`An MCP server did not close: ${String(error)}`));
  }

  private async open(id: string): Promise<Connection> {
    const row = this.row(id);
    return row.transport === 'stdio' ? this.start(row) : this.reach(row);
  }

  /** Starts a program on this computer and talks to it over its input and output. */
  private async start(row: ServerRow): Promise<Connection> {
    const values = this.valuesOf(row);
    // Without the app's own variables, which hold its session token.
    const env = { ...getDefaultEnvironment(), PATH: await loginPath(), ...values };
    if (process.platform !== 'win32' && values.PATH) env.PATH = joinPaths(values.PATH, await loginPath());
    const transport = new StdioClientTransport({ command: row.command, args: JSON.parse(row.args_json) as string[], env, cwd: os.homedir(), stderr: 'pipe' });
    let output = '';
    transport.stderr?.on('data', (data: Buffer) => (output = (output + data.toString()).slice(-2000)));
    try {
      return await this.shake(row.id, transport, START_TIMEOUT_MS);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new BadRequestException(
          `"${row.name}" could not start: the program "${row.command}" was not found. Install it, or enter its full path. (npx comes with Node.js, uvx with uv.)`,
        );
      }
      const said = hide(output.trim(), values).split('\n').slice(-6).join('\n');
      throw new BadGatewayException(`"${row.name}" could not start: ${hide(messageOf(error), values)}${said && `\n${said}`}`);
    }
  }

  /** Reaches a server over HTTP: Streamable HTTP, or SSE for older servers. */
  private async reach(row: ServerRow): Promise<Connection> {
    const url = new URL(row.url);
    const values = this.valuesOf(row);
    const options = {
      // Through the HTTP client's proxy and trusted CAs.
      fetch: ((target: string | URL, init?: object) => {
        const dispatcher = this.proxy.dispatcher(false);
        return undiciFetch(target, { ...init, ...(dispatcher ? { dispatcher } : {}) });
      }) as unknown as FetchLike,
      requestInit: { headers: values },
    };
    try {
      try {
        return await this.shake(row.id, new StreamableHTTPClientTransport(url, options), CONNECT_TIMEOUT_MS);
      } catch (error) {
        if (!(error instanceof StreamableHTTPError) || ![400, 404, 405].includes(error.code ?? 0)) throw error;
        return await this.shake(row.id, new SSEClientTransport(url, options), CONNECT_TIMEOUT_MS).catch((second: unknown) => {
          throw second instanceof SseError && second.code === 401 ? second : error;
        });
      }
    } catch (error) {
      const code = error instanceof StreamableHTTPError || error instanceof SseError ? error.code : undefined;
      if (code === 401 || code === 403 || (error instanceof Error && error.name === 'UnauthorizedError')) {
        throw new BadRequestException(
          `"${row.name}" did not accept the sign-in. Add a header such as Authorization with "Bearer" and your token. Servers that only offer a sign-in in the browser (OAuth) are not supported yet.`,
        );
      }
      throw new BadGatewayException(`"${row.name}" could not be reached: ${hide(messageOf(error), values)}`);
    }
  }

  private async shake(id: string, transport: Transport, timeout: number): Promise<Connection> {
    const client = new Client({ name: 'tiger-developer-platform', version: process.env.TIGER_APP_VERSION || '1.0.0' });
    try {
      await client.connect(transport, { timeout });
      const connection: Connection = { client, tools: await listTools(client), stale: false, idle: null };
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        connection.stale = true;
      });
      client.onclose = () => void this.lost(id, connection);
      return connection;
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  /** The program ended or the connection broke: the next use connects again. */
  private async lost(id: string, connection: Connection): Promise<void> {
    if (connection.idle) clearTimeout(connection.idle);
    const pending = this.connections.get(id);
    if (!pending || (await pending.catch(() => null)) !== connection || this.connections.get(id) !== pending) return;
    this.connections.delete(id);
    this.states.set(id, { state: 'off', error: null, tools: connection.tools.map(toTool) });
  }

  // Storage

  private row(id: string): ServerRow {
    const row = this.db.prepare('SELECT * FROM ai_mcp_servers WHERE id = ?').get(id) as ServerRow | undefined;
    if (!row) throw new NotFoundException('The MCP server was deleted.');
    return row;
  }

  get(id: string): McpServer {
    return this.toServer(this.row(id));
  }

  private toServer(row: ServerRow): McpServer {
    let valueNames: string[] = [];
    let problem: string | null = null;
    try {
      valueNames = Object.keys(this.valuesOf(row));
    } catch (error) {
      problem = messageOf(error);
    }
    const state = this.states.get(row.id) ?? { state: 'off' as const, error: null, tools: [] };
    return {
      id: row.id,
      name: row.name,
      transport: row.transport,
      command: row.command,
      args: JSON.parse(row.args_json) as string[],
      url: row.url,
      valueNames,
      enabled: row.enabled === 1,
      policies: this.policiesOf(row),
      ...state,
      error: state.error ?? problem,
    };
  }

  private policiesOf(row: ServerRow): Record<string, McpToolPolicy> {
    return JSON.parse(row.policies_json) as Record<string, McpToolPolicy>;
  }

  private valuesOf(row: ServerRow): Record<string, string> {
    if (!row.values_encrypted) return {};
    let text: string;
    try {
      text = this.vault.decrypt(row.values_encrypted);
    } catch {
      throw new BadRequestException(`The saved values of "${row.name}" could not be read. Enter them again in the MCP settings.`);
    }
    return JSON.parse(text) as Record<string, string>;
  }

  private write(id: string, payload: SaveMcpServerPayload, before: ServerRow | null): void {
    const name = payload.name.trim();
    const command = payload.transport === 'stdio' ? payload.command.trim() : '';
    const args = payload.transport === 'stdio' ? payload.args : [];
    let url = '';
    if (!name) throw new BadRequestException('Enter a name.');
    if (this.db.prepare('SELECT 1 FROM ai_mcp_servers WHERE name = ? COLLATE NOCASE AND id <> ?').get(name, id)) {
      throw new BadRequestException(`There is already an MCP server named "${name}".`);
    }
    if (payload.transport === 'stdio') {
      if (!command) throw new BadRequestException('Enter the command that starts the server.');
    } else url = checkedUrl(payload.url);

    const sameTarget =
      before !== null && before.transport === payload.transport && (payload.transport === 'stdio' ? before.command === command : new URL(before.url).origin === new URL(url).origin);
    const kept = before && payload.values.some(({ value }) => value === undefined) ? this.valuesOf(before) : {};
    const values: Record<string, string> = {};
    for (const { name: raw, value } of payload.values) {
      const key = raw.trim();
      if (!(payload.transport === 'http' ? /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/ : /^[^=\s\0]+$/).test(key)) throw new BadRequestException(`"${key}" is not a valid name.`);
      if (value !== undefined) values[key] = value;
      // A saved token does not follow to another server or program.
      else if (!sameTarget || !Object.hasOwn(kept, key)) throw new BadRequestException(`Enter the value of "${key}" again: it was saved for another ${payload.transport === 'http' ? 'address' : 'command'}.`);
      else values[key] = kept[key];
    }
    // Tools that run without asking were allowed for this very server.
    const unchanged = sameTarget && before.url === url && before.args_json === JSON.stringify(args);
    this.db
      .prepare(
        `INSERT INTO ai_mcp_servers (id, name, transport, command, args_json, url, values_encrypted, policies_json, enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, transport = excluded.transport, command = excluded.command, args_json = excluded.args_json, url = excluded.url,
           values_encrypted = excluded.values_encrypted, policies_json = excluded.policies_json, enabled = excluded.enabled`,
      )
      .run(
        id,
        name,
        payload.transport,
        command,
        JSON.stringify(args),
        url,
        Object.keys(values).length ? this.vault.encrypt(JSON.stringify(values)) : '',
        unchanged ? before.policies_json : JSON.stringify(withoutAllowed(before ? this.policiesOf(before) : {})),
        payload.enabled ? 1 : 0,
      );
  }
}

const withoutAllowed = (policies: Record<string, McpToolPolicy>) => Object.fromEntries(Object.entries(policies).filter(([, policy]) => policy !== 'allow'));

const toTool = ({ name, title, description, annotations }: ServerTool): McpServer['tools'][number] => ({
  name,
  title: title || annotations?.title || '',
  description: description ?? '',
  readOnly: annotations?.readOnlyHint === true,
});

async function listTools(client: Client): Promise<ServerTool[]> {
  if (!client.getServerCapabilities()?.tools) return [];
  const tools: ServerTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { timeout: CONNECT_TIMEOUT_MS });
    tools.push(...(page.tools as ServerTool[]));
    cursor = page.nextCursor;
  } while (cursor && tools.length < 1000);
  return tools;
}

function checkedUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw new BadRequestException('Enter the full address of the server, such as https://example.com/mcp.');
  }
  if (!/^https?:$/.test(url.protocol)) throw new BadRequestException('The address must start with https:// or http://.');
  if (url.username || url.password) throw new BadRequestException('Put the sign-in into a header, not into the address.');
  return url.href;
}

/** Text of a server without the values that were saved for it. */
const hide = (text: string, values: Record<string, string>) =>
  Object.values(values).reduce((result, value) => (value.length >= 6 ? result.replaceAll(value, '•••') : result), text).slice(0, 2000);

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? error.cause.message : '';
  return cause && !error.message.includes(cause) ? `${error.message} (${cause})` : error.message;
}

/** Rejects as soon as the signal aborts; the work itself goes on. */
function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason as Error);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}
