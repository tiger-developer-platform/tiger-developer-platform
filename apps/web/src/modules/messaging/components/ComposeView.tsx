import type { MessagingConnection, MessagingDestination, SendMessagesResult } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import CodeEditor from '../../../core/components/CodeEditor';
import { CheckCircle2, Loader2, Plus, Send, Trash2 } from '../../../core/icons';
import { draftProblem, newHeader, type DraftEncoding, type DraftHeader, type MessageDraft } from '../lib/draft';
import { formatJson } from '../lib/format';
import type { ComposeTab } from '../tabs';
import { controlClass, iconButtonClass, mainButtonClass, plainButtonClass } from './ui';

interface ComposeViewProps {
  tab: ComposeTab;
  connections: MessagingConnection[];
  /** Topics and queues of the chosen connection, when they are known. */
  destinations: MessagingDestination[] | null;
  onChange: (patch: Partial<Pick<ComposeTab, 'connectionId' | 'draft'>>) => void;
  onLoadDestinations: (connectionId: string) => void;
  /** Asks first where that is needed; null: not sent after all. */
  onSend: (connection: MessagingConnection, draft: MessageDraft) => Promise<SendMessagesResult | null>;
  onOpenDestination: (connectionId: string, destination: string) => void;
  onNewDestination: (connection: MessagingConnection, name: string) => void;
}

const ENCODINGS: Array<[DraftEncoding, string]> = [['text', 'Text'], ['base64', 'Base64'], ['null', 'None']];

/** Writes a message. It stays after it was sent, to send it again or a changed one. */
export default function ComposeView({ tab, connections, destinations, onChange, onLoadDestinations, onSend, onOpenDestination, onNewDestination }: ComposeViewProps) {
  const { draft, connectionId } = tab;
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ text: string; destination: string } | { error: string } | null>(null);
  const connection = connections.find((item) => item.id === connectionId) ?? null;
  const update = (patch: Partial<MessageDraft>) => onChange({ draft: { ...draft, ...patch } });
  const updateHeader = (id: string, patch: Partial<DraftHeader>) => update({ headers: draft.headers.map((header) => (header.id === id ? { ...header, ...patch } : header)) });
  const problem = !connection ? 'Choose a connection.' : connection.readOnly ? `"${connection.name}" is read-only: messages cannot be sent.` : draftProblem(draft);
  const formatted = draft.valueEncoding === 'text' ? formatJson(draft.value) : null;
  const target = destinations?.find((item) => item.name === draft.destination.trim());

  const missing = connection !== null && connection.capabilities.create && !connection.readOnly && destinations !== null && !target && draft.destination.trim() !== '';

  const load = useRef(onLoadDestinations);
  useEffect(() => {
    load.current = onLoadDestinations;
  });
  const needed = connectionId !== null && connection !== null && destinations === null;
  useEffect(() => {
    if (needed) load.current(connectionId!);
  }, [needed, connectionId]);

  const send = async () => {
    if (!connection || problem || sending) return;
    setSending(true);
    setResult(null);
    try {
      const sent = await onSend(connection, draft);
      if (sent) {
        const place = sent.positions[0];
        setResult({ text: `Sent at ${new Date().toLocaleTimeString(undefined, { hour12: false })}${place ? ` to partition ${place.partition}, offset ${place.offset}` : ''}.`, destination: draft.destination.trim() });
      }
    } catch (error) {
      setResult({ error: errorMessage(error, 'The message could not be sent.') });
    }
    setSending(false);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-0f1117) text-xs text-(--c-d5d8df)">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--c-252a33) px-3 py-2">
        <select aria-label="Connection" value={connectionId ?? ''} onChange={(event) => onChange({ connectionId: event.target.value || null })} className={`${controlClass} max-w-[220px]`}>
          <option value="">Choose a connection</option>
          {connections.map((item) => <option key={item.id} value={item.id}>{item.name}{item.readOnly ? ' (read-only)' : ''}</option>)}
        </select>
        <input aria-label="Topic" list={`${tab.id}-destinations`} value={draft.destination} spellCheck={false} onChange={(event) => update({ destination: event.target.value })} placeholder="Topic" className={`${controlClass} min-w-[200px] flex-1 font-mono`} />
        <datalist id={`${tab.id}-destinations`}>{destinations?.map((item) => <option key={item.name} value={item.name} />)}</datalist>
        {(connection?.capabilities.partitions ?? true) && (
          <select aria-label="Partition" value={draft.partition} onChange={(event) => update({ partition: event.target.value })} className={controlClass}>
            <option value="">{draft.keyEncoding === 'null' ? 'Any partition' : 'Partition by key'}</option>
            {Array.from({ length: Math.max(target?.partitions ?? 0, draft.partition ? Number(draft.partition) + 1 : 0) }, (_, index) => <option key={index} value={index}>Partition {index}</option>)}
          </select>
        )}
        <button type="button" onClick={() => void send()} disabled={sending || problem !== null} title={problem ?? 'Send the message (Ctrl+Enter)'} className={mainButtonClass}>
          {sending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
          Send
        </button>
      </div>
      {result && (
        <p role={'error' in result ? 'alert' : 'status'} className={`flex shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 py-2 ${'error' in result ? 'whitespace-pre-wrap text-red-300' : 'text-emerald-300'}`}>
          {'error' in result ? (
            <>
              <span className="min-w-0 break-words">{result.error}</span>
              {missing && <button type="button" onClick={() => onNewDestination(connection!, draft.destination.trim())} className="shrink-0 text-blue-400 hover:underline">Create {draft.destination.trim()}…</button>}
            </>
          ) : (
            <>
              <CheckCircle2 size={13} className="shrink-0" />
              {result.text}
              <button type="button" onClick={() => connectionId && onOpenDestination(connectionId, result.destination)} className="text-blue-400 hover:underline">Open {result.destination}</button>
            </>
          )}
        </p>
      )}
      {!result && connection && problem && (draft.value || draft.key || connection.readOnly) && <p className="shrink-0 border-b border-(--c-252a33) px-3 py-2 text-amber-300/90">{problem}</p>}

      {(connection?.capabilities.keys ?? true) && (
        <div className="flex shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 py-2">
          <span className="w-14 shrink-0 font-semibold text-(--c-aab1bd)">Key</span>
          <Encoding label="Key as" value={draft.keyEncoding} onChange={(keyEncoding) => update({ keyEncoding })} />
          <input aria-label="Key" value={draft.keyEncoding === 'null' ? '' : draft.key} disabled={draft.keyEncoding === 'null'} spellCheck={false} onChange={(event) => update({ key: event.target.value })} placeholder={draft.keyEncoding === 'null' ? 'Without a key' : ''} className={`${controlClass} min-w-0 flex-1 font-mono`} />
        </div>
      )}
      <div className="max-h-[35%] shrink-0 overflow-auto border-b border-(--c-252a33) px-3 py-2">
        <div className="flex items-center gap-2">
          <span className="w-14 shrink-0 font-semibold text-(--c-aab1bd)">Headers</span>
          <button type="button" onClick={() => update({ headers: [...draft.headers, newHeader()] })} className={plainButtonClass}>
            <Plus size={12} />
            Add
          </button>
        </div>
        {draft.headers.map((header, index) => (
          <div key={header.id} className="mt-1.5 flex items-center gap-2">
            <input aria-label={`Name of header ${index + 1}`} value={header.name} spellCheck={false} onChange={(event) => updateHeader(header.id, { name: event.target.value })} placeholder="Name" className={`${controlClass} w-[30%] font-mono`} />
            <Encoding label={`Header ${index + 1} as`} value={header.encoding} onChange={(encoding) => updateHeader(header.id, { encoding })} />
            <input aria-label={`Value of header ${index + 1}`} value={header.encoding === 'null' ? '' : header.value} disabled={header.encoding === 'null'} spellCheck={false} onChange={(event) => updateHeader(header.id, { value: event.target.value })} placeholder="Value" className={`${controlClass} min-w-0 flex-1 font-mono`} />
            <button type="button" aria-label={`Remove header ${header.name || index + 1}`} title="Remove" onClick={() => update({ headers: draft.headers.filter((item) => item.id !== header.id) })} className={iconButtonClass}>
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <span className="w-14 shrink-0 font-semibold text-(--c-aab1bd)">Value</span>
        <Encoding label="Value as" value={draft.valueEncoding} onChange={(valueEncoding) => update({ valueEncoding })} />
        {formatted !== null && formatted !== draft.value && <button type="button" onClick={() => update({ value: formatted })} className={plainButtonClass}>Format JSON</button>}
        {draft.valueEncoding === 'null' && <span className="text-(--c-737d8d)">Sends a message without a value (a tombstone): in a compacted topic it deletes its key.</span>}
      </div>
      <div className={`min-h-0 flex-1 border-t border-(--c-252a33) ${draft.valueEncoding === 'null' ? 'pointer-events-none opacity-40' : ''}`}>
        <CodeEditor value={draft.value} readOnly={draft.valueEncoding === 'null'} onChange={(value) => update({ value })} language={formatted !== null ? 'json' : 'text'} placeholder='{ "orderId": 1 }' onRun={() => void send()} ariaLabel="Value" />
      </div>
    </div>
  );
}

const Encoding = ({ label, value, onChange }: { label: string; value: DraftEncoding; onChange: (value: DraftEncoding) => void }) => (
  <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value as DraftEncoding)} className={`${controlClass} shrink-0`}>
    {ENCODINGS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
  </select>
);
