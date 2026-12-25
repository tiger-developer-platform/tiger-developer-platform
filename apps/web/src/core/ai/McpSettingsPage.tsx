import type { McpServer, McpToolPolicy, SaveMcpServerPayload } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../api/client';
import DialogFrame from '../components/DialogFrame';
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../components/Modal';
import { hintClass } from '../components/settingsControls';
import { ChevronRight, Loader2, Network, Pencil, RefreshCw, Trash2 } from '../icons';
import { notifyDataChanged } from '../lib/dataChanges';
import { confirmDialog } from '../lib/dialogs';
import { mcpApi } from './api';
import { joinCommand, parseMcpConfig } from './mcpConfig';
import McpServerForm from './McpServerForm';

const smallButton = 'rounded p-1.5 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white disabled:opacity-40';

/** Settings page of the MCP servers: programs and addresses whose tools AI Chat can use. */
export default function McpSettingsPage() {
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<{ kind: 'list' } | { kind: 'form'; server: McpServer | null } | { kind: 'json' }>({ kind: 'list' });
  const [connecting, setConnecting] = useState<ReadonlySet<string>>(new Set());

  const load = () =>
    mcpApi.list().then(
      (next) => {
        setServers(next);
        notifyDataChanged('ai:mcp');
      },
      (failure: unknown) => setError(errorMessage(failure, 'The MCP servers could not be read.')),
    );
  useEffect(() => {
    mcpApi.list().then(setServers, (failure: unknown) => setError(errorMessage(failure, 'The MCP servers could not be read.')));
  }, []);

  /** A failure to connect is kept with the server. */
  const connect = async (id: string) => {
    setConnecting((ids) => new Set(ids).add(id));
    await mcpApi.connect(id).catch(() => undefined);
    setConnecting((ids) => new Set([...ids].filter((item) => item !== id)));
    await load();
  };
  const attempt = (change: Promise<unknown>) => {
    setError(null);
    change.then(load, (failure: unknown) => setError(errorMessage(failure, 'The change could not be saved.')));
  };
  const saved = async (ids: string[]) => {
    setView({ kind: 'list' });
    setError(null);
    await load();
    for (const id of ids) void connect(id);
  };
  const remove = async (server: McpServer) => {
    if (await confirmDialog({ message: `Delete the MCP server "${server.name}" and its saved values?`, confirmLabel: 'Delete', danger: true })) attempt(mcpApi.remove(server.id));
  };

  return (
    <DialogFrame title="MCP servers" subtitle="Tools that AI Chat can use, such as for GitHub, files or your own systems" icon={<Network size={18} />} onClose={() => undefined}>
      <div className="overflow-auto p-5">
        {view.kind === 'form' ? (
          <McpServerForm
            server={view.server}
            onCancel={() => setView({ kind: 'list' })}
            onSave={async (payload) => {
              const { id } = await (view.server ? mcpApi.update(view.server.id, payload) : mcpApi.create(payload));
              void saved(payload.enabled ? [id] : []);
            }}
          />
        ) : view.kind === 'json' ? (
          <JsonImport onCancel={() => setView({ kind: 'list' })} onAdded={(ids) => void saved(ids)} />
        ) : (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-(--c-858d9b)">
              With the Model Context Protocol (MCP), the model in AI Chat can work with other systems. It asks you before each call, unless you allow a tool to run
              always. What a tool returns is sent to the provider of the chat.
            </p>
            {error && (
              <p role="alert" className="select-text text-xs text-red-400">
                {error}
              </p>
            )}
            {!servers && !error && <Loader2 size={16} className="mx-auto my-6 animate-spin text-(--c-626b7a)" />}
            {servers?.map((server) => (
              <ServerCard
                key={server.id}
                server={server}
                connecting={connecting.has(server.id)}
                onConnect={() => void connect(server.id)}
                onEdit={() => setView({ kind: 'form', server })}
                onRemove={() => void remove(server)}
                onEnable={(enabled) => attempt(mcpApi.update(server.id, { ...server, values: server.valueNames.map((name) => ({ name })), enabled }))}
                onPolicy={(tool, policy) => attempt(mcpApi.setPolicy(server.id, tool, policy))}
              />
            ))}
            <div className="flex gap-2 pt-1">
              <button type="button" onClick={() => setView({ kind: 'form', server: null })} className={primaryButtonClass}>
                Add Server
              </button>
              <button type="button" onClick={() => setView({ kind: 'json' })} title='Paste the "mcpServers" JSON from the instructions of a server' className={secondaryButtonClass}>
                Paste JSON…
              </button>
            </div>
          </div>
        )}
      </div>
    </DialogFrame>
  );
}

interface ServerCardProps {
  server: McpServer;
  connecting: boolean;
  onConnect: () => void;
  onEdit: () => void;
  onRemove: () => void;
  onEnable: (enabled: boolean) => void;
  onPolicy: (tool: string, policy: McpToolPolicy) => void;
}

function ServerCard({ server, connecting, onConnect, onEdit, onRemove, onEnable, onPolicy }: ServerCardProps) {
  const [open, setOpen] = useState(false);
  const busy = connecting || server.state === 'connecting';
  const color = busy ? 'bg-amber-400' : { connected: 'bg-emerald-500', failed: 'bg-red-500', off: 'bg-(--c-4b5563)', connecting: 'bg-amber-400' }[server.state];
  const state = busy ? 'Connecting…' : { connected: 'Connected', failed: 'Failed', off: 'Connects when it is needed', connecting: '' }[server.state];
  return (
    <section aria-label={server.name} className="rounded-lg border border-(--c-2b303b) bg-(--c-171b24)">
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        <span className={`h-2 w-2 shrink-0 rounded-full ${color}`} title={state} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-(--c-d5d8df)">{server.name}</p>
          <p className="truncate font-mono text-[11px] text-(--c-737d8d)">{server.transport === 'stdio' ? joinCommand([server.command, ...server.args]) : server.url}</p>
        </div>
        <button type="button" disabled={busy} onClick={onConnect} title="Connect again and read the tools" aria-label={`Connect ${server.name}`} className={smallButton}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
        </button>
        <button type="button" onClick={onEdit} title="Edit" aria-label={`Edit ${server.name}`} className={smallButton}>
          <Pencil size={13} />
        </button>
        <button type="button" onClick={onRemove} title="Delete" aria-label={`Delete ${server.name}`} className={smallButton}>
          <Trash2 size={13} />
        </button>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-(--c-9ca3af)">
          <input type="checkbox" checked={server.enabled} onChange={(event) => onEnable(event.target.checked)} />
          On
        </label>
      </div>
      {server.error && !busy && <p className="select-text whitespace-pre-wrap border-t border-(--c-252a33) px-3.5 py-2 text-xs text-red-400 [overflow-wrap:anywhere]">{server.error}</p>}
      {server.tools.length > 0 && (
        <div className="border-t border-(--c-252a33)">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 px-3.5 py-2 text-xs text-(--c-9ca3af) hover:text-white">
            <ChevronRight size={12} className={open ? 'rotate-90' : ''} />
            {server.tools.length} {server.tools.length === 1 ? 'tool' : 'tools'}
          </button>
          {open && (
            <ul className="space-y-2 px-3.5 pb-3">
              {server.tools.map((tool) => (
                <li key={tool.name} className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-xs text-(--c-d5d8df)">
                      {tool.name}
                      {tool.readOnly && <span className="ml-2 font-sans text-[10.5px] text-(--c-737d8d)">only reads, says the server</span>}
                    </p>
                    <p className="line-clamp-2 text-[11px] text-(--c-737d8d)" title={tool.description}>
                      {tool.description || tool.title}
                    </p>
                  </div>
                  <select
                    value={server.policies[tool.name] ?? 'ask'}
                    onChange={(event) => onPolicy(tool.name, event.target.value as McpToolPolicy)}
                    aria-label={`When ${tool.name} may run`}
                    className="h-7 shrink-0 rounded border border-(--c-343a46) bg-(--c-14171d) px-1.5 text-xs text-(--c-d5d8df) outline-none focus:border-blue-500"
                  >
                    <option value="ask">Ask each time</option>
                    <option value="allow">Always allow</option>
                    <option value="off">Off</option>
                  </select>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function JsonImport({ onCancel, onAdded }: { onCancel: () => void; onAdded: (ids: string[]) => void }) {
  const [json, setJson] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    setError(null);
    const ids: string[] = [];
    const problems: string[] = [];
    let servers: SaveMcpServerPayload[] = [];
    try {
      servers = parseMcpConfig(json);
    } catch (failure) {
      problems.push(errorMessage(failure, 'This could not be read.'));
    }
    for (const server of servers) {
      try {
        const { id, enabled } = await mcpApi.create(server);
        if (enabled) ids.push(id);
      } catch (failure) {
        problems.push(`${server.name}: ${errorMessage(failure, 'could not be added.')}`);
      }
    }
    setBusy(false);
    if (problems.length) setError(problems.join('\n') + (problems.length < servers.length ? '\nThe others were added.' : ''));
    else onAdded(ids);
  };
  return (
    <div className="space-y-3">
      <div>
        <label className={labelClass} htmlFor="mcp-json">
          JSON from the instructions of a server
        </label>
        <textarea
          id="mcp-json"
          autoFocus
          rows={12}
          value={json}
          onChange={(event) => setJson(event.target.value)}
          placeholder={'{\n  "mcpServers": {\n    "files": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/folder"]\n    }\n  }\n}'}
          spellCheck={false}
          className={`${inputClass} font-mono text-xs`}
        />
        <p className={hintClass}>The format of Claude Desktop, Cursor and VS Code. Commands run with your rights on this computer, so only add servers you trust.</p>
      </div>
      {error && (
        <p role="alert" className="select-text whitespace-pre-wrap text-xs text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={secondaryButtonClass}>
          Cancel
        </button>
        <button type="button" disabled={busy || !json.trim()} onClick={() => void add()} className={primaryButtonClass}>
          Add and Connect
        </button>
      </div>
    </div>
  );
}
