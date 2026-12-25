import type { McpServer, SaveMcpServerPayload } from '@tiger-developer-platform/contracts';
import { useState, type FormEvent } from 'react';

import { errorMessage } from '../api/client';
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../components/Modal';
import { hintClass, Segmented } from '../components/settingsControls';
import { useUnsavedQuestion } from '../components/settingsEmbedding';
import { Plus, X } from '../icons';
import { joinCommand, splitCommand } from './mcpConfig';

interface Value {
  key: number;
  name: string;
  value: string;
  /** Name under which the service keeps a value; it stays unless one is typed. */
  saved: string | null;
}

let nextKey = 0;
const EMPTY_VALUE = (): Value => ({ key: nextKey++, name: '', value: '', saved: null });

/** Adds or changes an MCP server. */
export default function McpServerForm({ server, onSave, onCancel }: { server: McpServer | null; onSave: (payload: SaveMcpServerPayload) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(server?.name ?? '');
  const [transport, setTransport] = useState<McpServer['transport']>(server?.transport ?? 'stdio');
  const [command, setCommand] = useState(server?.transport === 'stdio' ? joinCommand([server.command, ...server.args]) : '');
  const [url, setUrl] = useState(server?.url ?? '');
  const [values, setValues] = useState<Value[]>(() => (server?.valueNames ?? []).map((saved) => ({ ...EMPTY_VALUE(), name: saved, saved })));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useUnsavedQuestion(dirty ? 'Discard the changes to the MCP server?' : null);

  const stdio = transport === 'stdio';
  const change = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setDirty(true);
    setError(null);
  };
  const setValue = (key: number, patch: Partial<Value>) => change(setValues)(values.map((item) => (item.key === key ? { ...item, ...patch } : item)));

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const [program = '', ...args] = stdio ? splitCommand(command) : [];
      await onSave({
        name,
        transport,
        command: program,
        args,
        url: stdio ? '' : url,
        values: values.filter((item) => item.name.trim()).map((item) => (item.saved === item.name && !item.value ? { name: item.name } : { name: item.name, value: item.value })),
        enabled: server?.enabled ?? true,
      });
    } catch (failure) {
      setError(errorMessage(failure, 'The server could not be saved.'));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void save(event)} className="space-y-4">
      <div>
        <label className={labelClass} htmlFor="mcp-name">
          Name
        </label>
        <input id="mcp-name" autoFocus required maxLength={100} value={name} onChange={(event) => change(setName)(event.target.value)} placeholder="GitHub" className={inputClass} />
      </div>
      <div>
        <span className={labelClass}>Type</span>
        <Segmented
          compact
          label="Type"
          value={transport}
          options={[
            ['stdio', 'Program on this computer'],
            ['http', 'Address (HTTP)'],
          ]}
          onChange={change(setTransport)}
        />
      </div>
      {stdio ? (
        <div>
          <label className={labelClass} htmlFor="mcp-command">
            Command
          </label>
          <input
            id="mcp-command"
            required
            value={command}
            onChange={(event) => change(setCommand)(event.target.value)}
            placeholder="npx -y @modelcontextprotocol/server-filesystem /path/to/folder"
            spellCheck={false}
            className={`${inputClass} font-mono`}
          />
          <p className={hintClass}>It runs with your rights on this computer, so only add servers you trust. Put quotes around parts with spaces.</p>
        </div>
      ) : (
        <div>
          <label className={labelClass} htmlFor="mcp-url">
            Address
          </label>
          <input id="mcp-url" required value={url} onChange={(event) => change(setUrl)(event.target.value)} placeholder="https://example.com/mcp" spellCheck={false} className={`${inputClass} font-mono`} />
          <p className={hintClass}>Uses the HTTP client's proxy and trusted CAs. A sign-in in the browser (OAuth) is not supported yet; use a token in a header.</p>
        </div>
      )}
      <fieldset>
        <legend className={labelClass}>{stdio ? 'Environment variables' : 'Headers'}</legend>
        <div className="space-y-1.5">
          {values.map((item) => (
            <div key={item.key} className="flex items-center gap-1.5">
              <input
                value={item.name}
                onChange={(event) => setValue(item.key, { name: event.target.value })}
                placeholder={stdio ? 'API_KEY' : 'Authorization'}
                aria-label="Name"
                spellCheck={false}
                className={`${inputClass} max-w-[40%] font-mono`}
              />
              <input
                type="password"
                value={item.value}
                onChange={(event) => setValue(item.key, { value: event.target.value })}
                placeholder={item.saved !== null && item.saved === item.name ? 'Saved; type to replace' : stdio ? '' : 'Bearer …'}
                aria-label={`Value of ${item.name || 'the new entry'}`}
                autoComplete="off"
                className={`${inputClass} font-mono`}
              />
              <button type="button" onClick={() => change(setValues)(values.filter(({ key }) => key !== item.key))} title="Remove" aria-label={`Remove ${item.name || 'the entry'}`} className="shrink-0 p-1.5 text-(--c-858d9b) hover:text-white">
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
        <button type="button" onClick={() => change(setValues)([...values, EMPTY_VALUE()])} className="mt-1.5 flex items-center gap-1 text-[11px] text-blue-400 hover:underline">
          <Plus size={11} /> {stdio ? 'Add variable' : 'Add header'}
        </button>
        <p className={hintClass}>Values are stored encrypted and are not shown again.</p>
      </fieldset>
      {error && (
        <p role="alert" className="select-text text-xs text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className={secondaryButtonClass}>
          Cancel
        </button>
        <button type="submit" disabled={busy} className={primaryButtonClass}>
          {server ? 'Save' : 'Add and Connect'}
        </button>
      </div>
    </form>
  );
}
