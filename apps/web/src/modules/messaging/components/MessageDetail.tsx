import type { MessagingCapabilities, MessagingMessage } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import CodeEditor from '../../../core/components/CodeEditor';
import { Segmented } from '../../../core/components/settingsControls';
import SubTabs from '../../../core/components/SubTabs';
import { AlertTriangle, Copy, Pencil, Undo2 } from '../../../core/icons';
import { previewOf, readableValue, sizeText, timeText } from '../lib/format';
import { Notice, plainButtonClass } from './ui';

interface MessageDetailProps {
  message: MessagingMessage;
  capabilities: MessagingCapabilities;
  /** Why nothing can be sent; null when it can. */
  sendBlocker: string | null;
  sentBack: boolean;
  /** Loads the whole message when only its beginning is here. */
  onLoadAll: () => Promise<void>;
  onEdit: () => void;
  onSendBack: () => void;
}

type Section = 'value' | 'headers' | 'failure';

/** One message: its value, headers, and why it failed. */
export default function MessageDetail({ message, capabilities, sendBlocker, sentBack, onLoadAll, onEdit, onSendBack }: MessageDetailProps) {
  const [section, setSection] = useState<Section>(message.failure ? 'failure' : 'value');
  const [view, setView] = useState<'formatted' | 'raw'>('formatted');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { failure, value } = message;
  const shown = section === 'failure' && !failure ? 'value' : section;
  const readable = value ? readableValue(value) : null;
  const raw = view === 'raw' && value?.encoding === 'text';

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      await onLoadAll();
    } catch (problem) {
      setError(errorMessage(problem, 'The message could not be loaded.'));
    }
    setLoading(false);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-0f1117)">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-(--c-252a33) px-3 py-2 text-[11px] text-(--c-858d9b)">
        {capabilities.keys && (
          <span className="min-w-0 max-w-full truncate">
            Key <span className="font-mono text-(--c-d5d8df)" title={previewOf(message.key, 2000)}>{message.key ? previewOf(message.key) || '(empty)' : 'none'}</span>
          </span>
        )}
        {message.partition !== null && <span>Partition <span className="text-(--c-d5d8df)">{message.partition}</span></span>}
        {message.offset !== null && <span>Offset <span className="text-(--c-d5d8df)">{message.offset}</span></span>}
        <span className="text-(--c-d5d8df)">{timeText(message.timestamp)}</span>
        <span>{sizeText(message.size)}</span>
      </div>
      <SubTabs<Section>
        label="Message"
        value={shown}
        onChange={setSection}
        items={[
          ...(failure ? [{ id: 'failure' as const, label: 'Why it failed' }] : []),
          { id: 'value', label: 'Value' },
          { id: 'headers', label: 'Headers', badge: message.headers.length },
        ]}
        actions={
          <>
            {shown === 'value' && value?.encoding === 'text' && readable?.format !== 'text' && (
              <Segmented label="View" compact value={view} onChange={setView} options={[['formatted', 'Formatted'], ['raw', 'Raw']]} />
            )}
            {value && !message.cut && (
              <button type="button" title={value.encoding === 'text' ? 'Copy the value' : 'Copy the value as base64'} aria-label="Copy the value" onClick={() => void navigator.clipboard.writeText(shown === 'value' && !raw && readable?.format === 'json' ? readable.text : value.data)} className={plainButtonClass}>
                <Copy size={12} />
                Copy
              </button>
            )}
            <button type="button" disabled={sendBlocker !== null} title={sendBlocker ?? 'Opens the message as a new one, to change it and send it again'} onClick={onEdit} className={plainButtonClass}>
              <Pencil size={12} />
              Edit and send
            </button>
            {failure?.destination && (
              <button type="button" disabled={sendBlocker !== null} title={sendBlocker ?? `Sends the message to ${failure.destination} again`} onClick={onSendBack} className={plainButtonClass}>
                <Undo2 size={12} />
                {sentBack ? 'Sent back' : 'Send back'}
              </button>
            )}
          </>
        }
      />
      {shown === 'value' && message.cut && (
        <p className="flex shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 py-1.5 text-[11.5px] text-amber-300/90">
          {error ?? `Only the beginning of ${sizeText(message.size)} is shown.`}
          <button type="button" disabled={loading} onClick={() => void loadAll()} className="underline hover:text-white disabled:opacity-50">{loading ? 'Loading…' : 'Load all of it'}</button>
        </p>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {shown === 'value' &&
          (!value || !readable ? (
            <Notice>{capabilities.keys ? 'This message has no value (a tombstone): in a compacted topic it deletes its key.' : 'This message has no content.'}</Notice>
          ) : value.data === '' ? (
            <Notice>The value is empty.</Notice>
          ) : (
            <CodeEditor value={raw ? value.data : readable.text} readOnly language={!raw && readable.format === 'json' ? 'json' : 'text'} ariaLabel="Value" />
          ))}
        {shown === 'headers' &&
          (message.headers.length === 0 ? (
            <Notice>This message has no headers.</Notice>
          ) : (
            <table className="w-full border-collapse font-mono text-xs">
              <tbody>
                {message.headers.map((header, index) => (
                  <tr key={index} className="border-b border-(--c-1a1e27) align-top">
                    <th scope="row" className="w-[1%] whitespace-nowrap px-3 py-1.5 text-left font-medium text-(--c-aab1bd)">{header.name}</th>
                    <td className="whitespace-pre-wrap break-all px-3 py-1.5 text-(--c-d5d8df)">{header.value === null ? <i className="text-(--c-626b7a)">null</i> : header.value.encoding === 'text' ? header.value.data : <span className="text-amber-200/80" title="Binary, as hex">{previewOf(header.value)}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ))}
        {shown === 'failure' && failure && (
          <div className="space-y-3 p-4 text-xs">
            <p className="flex items-start gap-2 text-sm text-amber-300">
              <AlertTriangle size={15} className="mt-0.5 shrink-0" />
              <span className="min-w-0 whitespace-pre-wrap break-words">{failure.message ?? failure.type ?? 'The headers do not say why.'}</span>
            </p>
            {failure.type && failure.message && <p className="break-all font-mono text-(--c-aab1bd)">{failure.type}</p>}
            {failure.destination && (
              <p className="text-(--c-858d9b)">
                It came from <span className="text-(--c-d5d8df)">{failure.destination}</span>
                {failure.partition !== null && `, partition ${failure.partition}`}
                {failure.offset !== null && `, offset ${failure.offset}`}.
              </p>
            )}
            {failure.stack && <pre className="overflow-auto rounded-md border border-(--c-252a33) bg-(--c-12151c) p-3 font-mono text-[11px] leading-5 text-(--c-aab1bd)">{failure.stack}</pre>}
          </div>
        )}
      </div>
    </div>
  );
}
