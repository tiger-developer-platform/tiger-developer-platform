import { useEffect, useRef, useState } from 'react';

import CodeEditor from '../../../core/components/CodeEditor';
import ResizeHandle from '../../../core/components/ResizeHandle';
import { Segmented, Toggle } from '../../../core/components/settingsControls';
import { ArrowDown, ArrowUp, Eraser, Info, Loader2, Send, Settings2, X, Zap } from '../../../core/icons';
import type { Environments } from '../hooks/useEnvironments';
import { formatBytes, prettyBody, resolveVariables, unresolvedVariables, createRequest, type Variables } from '@tiger-developer-platform/http-engine/request';
import { hexBytes, type MessageFormat, type WebSocketDraft, type WebSocketEntry } from '../lib/websocket';
import type { WebSocketTab } from '../tabs';
import AuthEditor from './AuthEditor';
import KeyValueEditor from './KeyValueEditor';
import SubTabs from '../../../core/components/SubTabs';

interface WebSocketViewProps {
  tab: WebSocketTab;
  variables: Variables;
  environments: Environments;
  onChange: (draft: WebSocketDraft) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  /** Sends the message being written. */
  onSend: () => void;
  onClear: () => void;
  onManageEnvironments: () => void;
}

type Section = 'message' | 'headers' | 'auth' | 'settings';
type Filter = 'all' | 'in' | 'out';

const DEFAULT_SPLIT = 0.4;
const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour12: false }) + `.${String(at % 1000).padStart(3, '0')}`;

/** A WebSocket connection: address, message composer, and the message log. */
export default function WebSocketView({ tab, variables, environments, onChange, onConnect, onDisconnect, onSend, onClear, onManageEnvironments }: WebSocketViewProps) {
  const { draft } = tab;
  const [section, setSection] = useState<Section>('message');
  const [split, setSplit] = useState(DEFAULT_SPLIT);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const update = (patch: Partial<WebSocketDraft>) => onChange({ ...draft, ...patch });
  const connected = tab.status === 'open';
  const busy = tab.status === 'connecting';
  const missing = unresolvedVariables(createRequest({ url: draft.url, headers: draft.headers, auth: draft.auth }), variables);
  const resolvedUrl = resolveVariables(draft.url, variables);

  const shown = tab.entries.filter(
    (entry) =>
      (filter === 'all' || entry.kind === filter) &&
      (!search || (entry.binary ? false : entry.data.toLowerCase().includes(search.toLowerCase()))),
  );

  // Follow new messages unless the user scrolled up.
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current) logEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [shown.length]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-0f1117)">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 text-xs">
        <span className="flex items-center gap-1.5 font-semibold text-(--c-aab1bd)">
          <Zap size={13} className="text-violet-400" />
          WebSocket
        </span>
        <span className="min-w-0 flex-1 truncate text-(--c-626b7a)">Connections are not saved in collections; the tab keeps its settings.</span>
        <select
          aria-label="Environment"
          value={environments.activeId ?? ''}
          onChange={(event) => environments.setActiveId(event.target.value || null)}
          className={`h-6 max-w-[200px] shrink-0 cursor-pointer rounded border border-(--c-303541) bg-(--c-171b24) px-1.5 text-xs outline-none focus:border-blue-500 ${
            environments.active ? 'text-emerald-300' : 'text-(--c-858d9b)'
          }`}
        >
          <option value="">No environment</option>
          {environments.environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environment.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={onManageEnvironments}
          title="Manage environments"
          aria-label="Manage environments"
          className="shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white"
        >
          <Settings2 size={14} />
        </button>
      </div>

      <form
        className="flex shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (connected || busy) onDisconnect();
          else onConnect();
        }}
      >
        <div className="flex min-w-0 flex-1 items-center rounded-md border border-(--c-343a46) bg-(--c-171b24) focus-within:border-blue-500">
          <span
            className={`h-8 shrink-0 rounded-l-md border-r border-(--c-343a46) px-3 font-mono text-xs font-semibold leading-8 ${connected ? 'text-emerald-400' : 'text-violet-400'}`}
            title={connected ? 'Connected' : busy ? 'Connecting' : 'Not connected'}
          >
            WS
          </span>
          <input
            aria-label="WebSocket URL"
            value={draft.url}
            placeholder="wss://echo.example.com/socket or localhost:8080/ws"
            spellCheck={false}
            autoFocus={!draft.url}
            readOnly={connected || busy}
            title={resolvedUrl !== draft.url ? resolvedUrl : undefined}
            onChange={(event) => update({ url: event.target.value })}
            className="h-8 min-w-0 flex-1 bg-transparent px-3 font-mono text-[13px] text-(--c-e6e8ec) outline-none placeholder:text-(--c-4b5260) read-only:text-(--c-aab1bd)"
          />
        </div>
        <button
          type="submit"
          disabled={!draft.url.trim() && !connected}
          className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-4 text-[13px] font-semibold text-white disabled:opacity-50 ${
            connected || busy ? 'bg-red-600 hover:bg-red-500' : 'bg-blue-600 hover:bg-blue-500'
          }`}
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Zap size={14} />}
          {connected ? 'Disconnect' : busy ? 'Cancel' : 'Connect'}
        </button>
      </form>
      {missing.length > 0 && (
        <p className="flex shrink-0 items-center gap-1.5 border-b border-(--c-252a33) px-3 py-1.5 text-[11.5px] text-amber-300/90">
          <Info size={12} />
          Not defined {environments.active ? `in "${environments.active.name}"` : '(no environment selected)'}:{' '}
          <span className="font-mono">{missing.map((name) => `{{${name}}}`).join(', ')}</span>
        </p>
      )}

      <div ref={area} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 shrink-0 flex-col" style={{ height: `${split * 100}%` }}>
          <SubTabs<Section>
            label="Connection"
            value={section}
            onChange={setSection}
            items={[
              { id: 'message', label: 'Message' },
              { id: 'headers', label: 'Headers', badge: draft.headers.filter((row) => row.enabled && row.name).length },
              { id: 'auth', label: 'Auth', badge: draft.auth.type !== 'none' ? '•' : null },
              { id: 'settings', label: 'Settings' },
            ]}
          />
          <div className="min-h-0 flex-1 overflow-auto">
            {section === 'message' && (
              <div className="flex h-full min-h-0 flex-col">
                <div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
                  <Segmented<MessageFormat>
                    label="Message format"
                    compact
                    value={draft.format}
                    onChange={(format) => update({ format })}
                    options={[
                      ['text', 'Text'],
                      ['json', 'JSON'],
                      ['binary', 'Binary'],
                    ]}
                  />
                  <span className="min-w-0 flex-1 truncate text-[11px] text-(--c-626b7a)">
                    {draft.format === 'binary' ? 'Hex bytes (01 ff 2a) or base64.' : 'Ctrl+Enter sends. {{variables}} are filled in.'}
                  </span>
                  <button
                    type="button"
                    onClick={onSend}
                    disabled={!connected}
                    title={connected ? 'Send the message (Ctrl+Enter)' : 'Connect first'}
                    className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
                  >
                    <Send size={12} />
                    Send
                  </button>
                </div>
                <div className="min-h-0 flex-1 border-t border-(--c-252a33)">
                  <CodeEditor
                    value={draft.message}
                    onChange={(message) => update({ message })}
                    language={draft.format === 'json' ? 'json' : 'text'}
                    placeholder={draft.format === 'json' ? '{ "type": "subscribe", "channel": "news" }' : draft.format === 'binary' ? '01 ff 2a' : 'Message'}
                    onRun={() => connected && onSend()}
                    ariaLabel="Message"
                  />
                </div>
              </div>
            )}
            {section === 'headers' && (
              <>
                <KeyValueEditor label="Headers" rows={draft.headers} onChange={(headers) => update({ headers })} namePlaceholder="Header" />
                <p className="px-3 py-2 text-[11px] text-(--c-626b7a)">Sent with the handshake. Authorization is added from Auth unless set here.</p>
              </>
            )}
            {section === 'auth' && (
              <div className="max-w-[560px] p-4">
                <AuthEditor
                  id={tab.id}
                  auth={draft.auth}
                  onChange={(auth) => update({ auth })}
                  oauth={{ owner: `tab-${tab.id}`, variables, insecure: draft.insecure }}
                />
              </div>
            )}
            {section === 'settings' && (
              <div className="max-w-[560px] space-y-3 p-4">
                <div>
                  <label className="mb-1 block text-xs text-(--c-aab1bd)" htmlFor={`${tab.id}-protocols`}>
                    Subprotocols
                  </label>
                  <input
                    id={`${tab.id}-protocols`}
                    value={draft.protocols}
                    onChange={(event) => update({ protocols: event.target.value })}
                    placeholder="graphql-transport-ws, json"
                    spellCheck={false}
                    className="h-8 w-full rounded-md border border-(--c-343a46) bg-(--c-171b24) px-2.5 font-mono text-xs text-(--c-e6e8ec) outline-none focus:border-blue-500"
                  />
                  <p className="mt-1 text-[11px] text-(--c-626b7a)">Offered in Sec-WebSocket-Protocol, separated by commas.</p>
                </div>
                <Toggle
                  label="Accept any certificate"
                  hint="Connects to wss:// servers with self-signed, expired or mismatched certificates."
                  checked={draft.insecure}
                  onChange={(insecure) => update({ insecure })}
                />
              </div>
            )}
          </div>
        </div>

        <ResizeHandle
          orientation="horizontal"
          label="Resize message and log"
          onResize={(y) => {
            const rect = area.current?.getBoundingClientRect();
            if (rect && rect.height > 0) setSplit(Math.min(0.8, Math.max(0.15, (y - rect.top) / rect.height)));
          }}
          onStep={(delta) => {
            const height = area.current?.getBoundingClientRect().height ?? 600;
            setSplit((value) => Math.min(0.8, Math.max(0.15, value + delta / height)));
          }}
          onReset={() => setSplit(DEFAULT_SPLIT)}
        />

        <div className="flex min-h-0 flex-1 flex-col border-t border-(--c-252a33)">
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 text-xs">
            <span className="font-semibold text-(--c-aab1bd)">Messages</span>
            <span className="text-(--c-626b7a)">{tab.entries.filter((entry) => entry.kind === 'in' || entry.kind === 'out').length}</span>
            <Segmented<Filter>
              label="Show"
              compact
              value={filter}
              onChange={setFilter}
              options={[
                ['all', 'All'],
                ['in', 'Received'],
                ['out', 'Sent'],
              ]}
            />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search"
              aria-label="Search messages"
              className="h-6 w-40 rounded border border-(--c-2b303b) bg-(--c-171b24) px-2 text-xs text-(--c-d5d8df) outline-none focus:border-blue-500"
            />
            <span className="ml-auto" />
            <span className={connected ? 'text-emerald-400' : busy ? 'text-blue-400' : 'text-(--c-626b7a)'}>
              {connected ? 'Connected' : busy ? 'Connecting…' : 'Not connected'}
            </span>
            <button
              type="button"
              onClick={onClear}
              disabled={tab.entries.length === 0}
              title="Clear the messages"
              aria-label="Clear the messages"
              className="rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white disabled:opacity-40"
            >
              <Eraser size={13} />
            </button>
          </div>
          <div
            className="min-h-0 flex-1 overflow-auto font-mono text-xs"
            onScroll={(event) => {
              const target = event.currentTarget;
              follow.current = target.scrollHeight - target.scrollTop - target.clientHeight < 40;
            }}
          >
            {shown.length === 0 ? (
              <p className="p-4 font-sans text-xs text-(--c-626b7a)">
                {tab.entries.length ? 'No messages match.' : connected ? 'No messages yet.' : 'Connect to send and receive messages.'}
              </p>
            ) : (
              <ul aria-label="Messages">
                {shown.map((entry) => (
                  <MessageRow
                    key={entry.id}
                    entry={entry}
                    open={expanded === entry.id}
                    onToggle={() => setExpanded(expanded === entry.id ? null : entry.id)}
                  />
                ))}
              </ul>
            )}
            <div ref={logEnd} />
          </div>
        </div>
      </div>
    </div>
  );
}

function MessageRow({ entry, open, onToggle }: { entry: WebSocketEntry; open: boolean; onToggle: () => void }) {
  if (entry.kind === 'info' || entry.kind === 'error') {
    return (
      <li className={`flex items-start gap-2 border-b border-(--c-1a1e27) px-3 py-1 font-sans text-[11.5px] ${entry.kind === 'error' ? 'text-red-300' : 'text-(--c-858d9b)'}`}>
        <span className="shrink-0 font-mono text-[10.5px] text-(--c-4b5260)">{time(entry.at)}</span>
        {entry.kind === 'error' ? <X size={12} className="mt-0.5 shrink-0" /> : <Info size={12} className="mt-0.5 shrink-0" />}
        <span className="min-w-0 break-words">{entry.data}</span>
      </li>
    );
  }
  const text = entry.binary ? hexBytes(entry.data, open ? 4096 : 64) : entry.data;
  const pretty = open && !entry.binary ? prettyBody({ body: entry.data, bodyEncoding: 'text', contentType: 'application/json' }) : null;
  const cut = entry.size > (entry.binary ? atob(entry.data).length : new TextEncoder().encode(entry.data).length);
  return (
    <li className="border-b border-(--c-1a1e27) hover:bg-(--c-12151c)">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2 px-3 py-1 text-left">
        <span className="shrink-0 text-[10.5px] leading-[18px] text-(--c-4b5260)">{time(entry.at)}</span>
        {entry.kind === 'in' ? (
          <ArrowDown size={12} className="mt-[3px] shrink-0 text-emerald-400" aria-label="Received" />
        ) : (
          <ArrowUp size={12} className="mt-[3px] shrink-0 text-blue-400" aria-label="Sent" />
        )}
        <span className={`min-w-0 flex-1 ${open ? 'whitespace-pre-wrap break-all' : 'truncate'} ${entry.binary ? 'text-amber-200/80' : 'text-(--c-d5d8df)'}`}>
          {pretty?.text ?? text}
        </span>
        <span className="shrink-0 text-[10.5px] leading-[18px] text-(--c-626b7a)">
          {entry.binary ? 'binary · ' : ''}
          {formatBytes(entry.size)}
        </span>
      </button>
      {open && cut && <p className="px-3 pb-1 pl-[104px] font-sans text-[11px] text-amber-300/90">Shown cut short; the message has {formatBytes(entry.size)}.</p>}
    </li>
  );
}
