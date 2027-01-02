import type { MessagingConnection, MessagingDestinationDetail, MessagingFilter, MessagingMessage, MessagingStart } from '@tiger-developer-platform/contracts';
import { memo, useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { errorMessage } from '../../../core/api/client';
import ResizeHandle from '../../../core/components/ResizeHandle';
import SubTabs from '../../../core/components/SubTabs';
import { AlertTriangle, Info, Loader2, Play, RefreshCw, Search, Send, Square, Undo2, Zap } from '../../../core/icons';
import { messagingApi } from '../api';
import { countText, previewOf, propertyHint, sizeText, timeText } from '../lib/format';
import { LIVE_LIMIT, useMessages, type MessageQuery } from '../useMessages';
import GroupsView from './GroupsView';
import MessageDetail from './MessageDetail';
import { cellClass, controlClass, headCellClass, mainButtonClass, Notice, plainButtonClass } from './ui';

interface DestinationViewProps {
  connection: MessagingConnection;
  destination: string;
  onCompose: () => void;
  /** Opens a message as a new one. */
  onEdit: (message: MessagingMessage) => void;
  /** Asks, and sends messages to where they came from. Resolves with the ids of those that were sent. */
  onSendBack: (messages: MessagingMessage[]) => Promise<string[]>;
}

type Section = 'messages' | 'partitions' | 'groups';

const STARTS: Record<MessagingStart['from'], string> = { newest: 'Newest first', oldest: 'Oldest first', time: 'From a time', offset: 'From an offset' };
const PLACES: Array<[MessagingFilter['in'], string]> = [['any', 'Anywhere'], ['value', 'Value'], ['key', 'Key'], ['headers', 'Headers']];
const LIMITS = [50, 100, 500, 1000];
const DEFAULT_SPLIT = 0.55;

/** The local time an hour ago, in the form the input takes. */
const anHourAgo = () => {
  const date = new Date(Date.now() - 3_600_000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

/** A topic or a queue: its messages, partitions and readers. */
export default function DestinationView({ connection, destination, onCompose, onEdit, onSendBack }: DestinationViewProps) {
  const { capabilities } = connection;
  const [section, setSection] = useState<Section>('messages');
  const [detail, setDetail] = useState<MessagingDestinationDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const loadDetail = () =>
    messagingApi.destination(connection.id, destination).then(
      (found) => {
        setDetail(found);
        setDetailError(null);
      },
      (error: unknown) => setDetailError(errorMessage(error, 'The topic could not be read.')),
    );
  const latestLoad = useRef(loadDetail);
  useEffect(() => {
    void latestLoad.current();
  }, []);

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-0f1117) text-xs text-(--c-d5d8df)">
      <SubTabs<Section>
        label={destination}
        value={section}
        onChange={(next) => {
          setSection(next);
          if (next === 'partitions') void loadDetail();
        }}
        items={[
          { id: 'messages', label: 'Messages' },
          { id: 'partitions', label: capabilities.partitions ? 'Partitions and settings' : 'Settings' },
          ...(capabilities.groups ? [{ id: 'groups' as const, label: 'Consumer groups' }] : []),
        ]}
        actions={
          <>
            <span className="truncate text-[11px] text-(--c-626b7a)">{detail && `${countText(detail.messages)} message${detail.messages === 1 ? '' : 's'}${detail.partitions ? ` · ${detail.partitions} partition${detail.partitions === 1 ? '' : 's'}` : ''}`}</span>
            <button type="button" disabled={connection.readOnly} title={connection.readOnly ? 'The connection is read-only' : `Write a message to ${destination}`} onClick={onCompose} className={plainButtonClass}>
              <Send size={12} />
              New message
            </button>
          </>
        }
      />
      {/* Stays mounted, so that the live view goes on. */}
      <div className={section === 'messages' ? 'min-h-0 flex-1' : 'hidden'}>
        <Messages connection={connection} destination={destination} partitions={detail?.partitions ?? null} onRead={() => void loadDetail()} onEdit={onEdit} onSendBack={onSendBack} />
      </div>
      {section === 'partitions' && (
        <div className="min-h-0 flex-1 overflow-auto">
          {detailError ? (
            <Notice error action={<button type="button" onClick={() => void loadDetail()} className={plainButtonClass}>Try again</button>}>{detailError}</Notice>
          ) : !detail ? (
            <Notice loading>Reading the topic…</Notice>
          ) : (
            <PartitionsAndSettings detail={detail} />
          )}
        </div>
      )}
      {section === 'groups' && (
        <div className="min-h-0 flex-1">
          <GroupsView connection={connection} destination={destination} />
        </div>
      )}
    </div>
  );
}

interface MessagesProps extends Pick<DestinationViewProps, 'connection' | 'destination' | 'onEdit' | 'onSendBack'> {
  partitions: number | null;
  /** The messages were read again. */
  onRead: () => void;
}

function Messages({ connection, destination, partitions, onRead, onEdit, onSendBack }: MessagesProps) {
  const { capabilities } = connection;
  const list = useMessages(connection.id, destination);
  const [from, setFrom] = useState<MessagingStart['from']>('newest');
  const [time, setTime] = useState(anHourAgo);
  const [offset, setOffset] = useState('0');
  const [partition, setPartition] = useState('');
  const [limit, setLimit] = useState(100);
  const [text, setText] = useState('');
  const [place, setPlace] = useState<MessagingFilter['in']>('any');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [sentBack, setSentBack] = useState<ReadonlySet<string>>(new Set());
  /** Messages that were loaded whole, by id. */
  const [whole, setWhole] = useState<Record<string, MessagingMessage>>({});
  const [split, setSplit] = useState(DEFAULT_SPLIT);
  const area = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);

  const { messages, status, query: answered } = list;
  const busy = status === 'reading' || status === 'starting';
  const live = status === 'live' || status === 'starting';
  const picked = messages.find((message) => message.id === selectedId);
  const selected = picked ? (whole[picked.id] ?? picked) : null;
  const returnable = messages.filter((message) => message.failure?.destination);
  const marked = returnable.filter((message) => checked.has(message.id));
  const sendBlocker = connection.readOnly ? 'The connection is read-only' : null;

  const query = (): MessageQuery => ({
    partition: partition === '' ? null : Number(partition),
    start: from === 'time' ? { from, time: new Date(time).toISOString() } : from === 'offset' ? { from, offset: offset.trim() } : { from },
    limit,
    filter: text ? { text, in: place } : null,
  });
  const invalid = (from === 'time' && Number.isNaN(Date.parse(time))) || (from === 'offset' && !/^\d{1,18}$/.test(offset.trim()));
  const clear = () => {
    setSelectedId(null);
    setChecked(new Set());
  };
  const read = () => {
    if (invalid) return;
    clear();
    void list.read(query());
    onRead();
  };
  const toggleLive = () => {
    if (live) {
      list.stop();
      return;
    }
    clear();
    void list.live({ ...query(), start: { from: 'newest' } });
  };

  // Shows the newest messages at once, where looking changes nothing.
  const firstRead = useRef({ read: list.read, query, allowed: capabilities.readWarning === null });
  useEffect(() => {
    const { read: start, query: first, allowed } = firstRead.current;
    if (allowed) void start(first());
  }, []);

  const loadAll = async (message: MessagingMessage) => {
    const all = whole[message.id] ?? (message.cut ? await messagingApi.message(connection.id, destination, message.id) : message);
    if (message.cut) setWhole((before) => ({ ...before, [message.id]: all }));
    return all;
  };
  const sendBack = async (chosen: MessagingMessage[]) => {
    const sent = await onSendBack(chosen);
    setSentBack((before) => new Set([...before, ...sent]));
    setChecked((before) => new Set([...before].filter((id) => !sent.includes(id))));
  };
  // Rows keep the function of an earlier drawing, so it starts from the newest state.
  const check = (ids: string[], on: boolean) =>
    setChecked((before) => {
      const next = new Set(before);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });

  const onKeyDown = (event: KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !messages.length) return;
    event.preventDefault();
    const at = messages.findIndex((message) => message.id === selectedId);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? messages.length - 1 : Math.min(messages.length - 1, Math.max(0, at + (event.key === 'ArrowDown' ? 1 : -1)));
    setSelectedId(messages[next].id);
    rows.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <form
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--c-252a33) px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          read();
        }}
      >
        <select aria-label="Where to start" value={from} disabled={live} onChange={(event) => setFrom(event.target.value as MessagingStart['from'])} className={controlClass}>
          {capabilities.starts.map((start) => <option key={start} value={start}>{STARTS[start]}</option>)}
        </select>
        {from === 'time' && <input type="datetime-local" aria-label="Time" value={time} disabled={live} onChange={(event) => setTime(event.target.value)} className={controlClass} />}
        {from === 'offset' && <input aria-label="Offset" inputMode="numeric" value={offset} disabled={live} onChange={(event) => setOffset(event.target.value)} className={`${controlClass} w-28 ${invalid ? 'border-red-500/60' : ''}`} />}
        {capabilities.partitions && (
          <select aria-label="Partition" value={partition} disabled={live} onChange={(event) => setPartition(event.target.value)} className={controlClass}>
            <option value="">All partitions</option>
            {Array.from({ length: partitions ?? 0 }, (_, index) => <option key={index} value={index}>Partition {index}</option>)}
          </select>
        )}
        <div className="flex h-7 min-w-[180px] flex-1 items-center gap-1.5 rounded border border-(--c-2b303b) bg-(--c-171b24) pl-2 focus-within:border-blue-500">
          <Search size={12} className="shrink-0 text-(--c-626b7a)" />
          <input value={text} disabled={live} onChange={(event) => setText(event.target.value)} placeholder="Only messages with this text" aria-label="Only messages with this text" className="min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5260) disabled:opacity-50" />
          <select aria-label="Where the text is" value={place} disabled={live} onChange={(event) => setPlace(event.target.value as MessagingFilter['in'])} className="h-full border-l border-(--c-2b303b) bg-transparent px-1 text-[11px] text-(--c-858d9b) outline-none">
            {PLACES.filter(([value]) => value !== 'key' || capabilities.keys).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <select aria-label="How many messages" value={limit} disabled={live} onChange={(event) => setLimit(Number(event.target.value))} className={controlClass}>
          {LIMITS.map((count) => <option key={count} value={count}>{count} messages</option>)}
        </select>
        {status === 'reading' ? (
          <button type="button" onClick={list.stop} className={mainButtonClass}>
            <Square size={11} />
            Stop
          </button>
        ) : (
          <button type="submit" disabled={live || invalid} className={mainButtonClass}>
            {answered ? <RefreshCw size={12} /> : <Play size={12} />}
            Read
          </button>
        )}
        <button type="button" aria-pressed={live} disabled={status === 'reading'} onClick={toggleLive} title={live ? 'Stop following' : 'Show new messages as they arrive'} className={`${plainButtonClass} ${live ? 'border-emerald-500/50 text-emerald-400' : ''}`}>
          {status === 'starting' ? <Loader2 size={12} className="animate-spin" /> : live ? <Square size={11} /> : <Zap size={12} />}
          Live
        </button>
      </form>
      {capabilities.readWarning && <Line warning>{capabilities.readWarning}</Line>}
      {list.warnings.map((warning) => <Line key={warning} warning>{warning}</Line>)}
      {list.error && messages.length > 0 && <Line warning>{list.error}</Line>}

      <div ref={area} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-col" style={selected ? { height: `${split * 100}%` } : { flex: 1 }}>
          <div ref={rows} tabIndex={0} role="group" aria-label={`Messages of ${destination}`} onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-blue-500/60">
            {messages.length === 0 ? (
              <Empty list={list} filtered={Boolean(answered?.filter)} onRetry={read} />
            ) : (
              <table className="w-full min-w-[720px] table-fixed border-collapse">
                <colgroup>
                  {returnable.length > 0 && <col className="w-9" />}
                  <col className="w-[178px]" />
                  {capabilities.partitions && <col className="w-[104px]" />}
                  {capabilities.keys && <col className="w-[18%]" />}
                  <col />
                  <col className="w-[76px]" />
                </colgroup>
                <thead>
                  <tr>
                    {returnable.length > 0 && (
                      <th className={headCellClass}>
                        <input type="checkbox" aria-label="Choose all that can be sent back" checked={marked.length === returnable.length} ref={(box) => { if (box) box.indeterminate = marked.length > 0 && marked.length < returnable.length; }} onChange={(event) => check(returnable.map((message) => message.id), event.target.checked)} />
                      </th>
                    )}
                    <th className={headCellClass}>Time</th>
                    {capabilities.partitions && <th className={headCellClass}><abbr title="Partition : offset" className="no-underline">Offset</abbr></th>}
                    {capabilities.keys && <th className={headCellClass}>Key</th>}
                    <th className={headCellClass}>Value</th>
                    <th className={`${headCellClass} text-right`}>Size</th>
                  </tr>
                </thead>
                <tbody>
                  {messages.map((message, index) => (
                    <Row
                      key={message.id}
                      message={message}
                      index={index}
                      selected={message.id === selectedId}
                      checkable={returnable.length > 0}
                      checked={checked.has(message.id)}
                      sentBack={sentBack.has(message.id)}
                      partitions={capabilities.partitions}
                      keys={capabilities.keys}
                      onSelect={setSelectedId}
                      onCheck={(id, on) => check([id], on)}
                    />
                  ))}
                </tbody>
              </table>
            )}
            {messages.length > 0 && !live && list.cursor && (
              <div className="flex justify-center p-3">
                <button type="button" disabled={busy} onClick={list.more} className={plainButtonClass}>
                  {busy && <Loader2 size={12} className="animate-spin" />}
                  {list.unfinished ? 'Search on' : 'Load more'}
                </button>
              </div>
            )}
          </div>
          {(messages.length > 0 || live) && (
            <div className="flex h-8 shrink-0 items-center gap-3 border-t border-(--c-252a33) px-3 text-[11px] text-(--c-737d8d)">
              {live && <span className="flex items-center gap-1.5 text-emerald-400"><span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />Live</span>}
              <span role="status">
                {countText(messages.length)} shown
                {answered?.filter && !live && ` of ${countText(list.scanned)} searched`}
                {live && messages.length >= LIVE_LIMIT && ', the oldest are left out'}
                {list.skipped > 0 && ` · ${countText(list.skipped)} not shown: they arrive too fast`}
              </span>
              {marked.length > 0 && (
                <button type="button" disabled={sendBlocker !== null} title={sendBlocker ?? undefined} onClick={() => void sendBack(marked)} className="ml-auto flex items-center gap-1.5 text-blue-400 hover:underline disabled:opacity-50">
                  <Undo2 size={12} />
                  Send {marked.length} back to where {marked.length === 1 ? 'it' : 'they'} came from
                </button>
              )}
            </div>
          )}
        </div>
        {selected && (
          <>
            <ResizeHandle
              orientation="horizontal"
              label="Resize the list and the message"
              onResize={(y) => {
                const rect = area.current?.getBoundingClientRect();
                if (rect?.height) setSplit(Math.min(0.85, Math.max(0.15, (y - rect.top) / rect.height)));
              }}
              onStep={(delta) => setSplit((value) => Math.min(0.85, Math.max(0.15, value + delta / (area.current?.getBoundingClientRect().height ?? 600))))}
              onReset={() => setSplit(DEFAULT_SPLIT)}
            />
            <div className="min-h-0 flex-1 border-t border-(--c-252a33)">
              <MessageDetail
                key={selected.id}
                message={selected}
                capabilities={capabilities}
                sendBlocker={sendBlocker}
                sentBack={sentBack.has(selected.id)}
                onLoadAll={async () => void (await loadAll(selected))}
                onEdit={() => onEdit(selected)}
                onSendBack={() => void sendBack([selected])}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function Empty({ list, filtered, onRetry }: { list: ReturnType<typeof useMessages>; filtered: boolean; onRetry: () => void }) {
  if (list.error) return <Notice error action={<button type="button" onClick={onRetry} className={plainButtonClass}>Try again</button>}>{list.error}</Notice>;
  if (list.status === 'live') return <Notice loading>Waiting for new messages…</Notice>;
  if (list.status !== 'idle') return <Notice loading>{filtered ? 'Searching…' : 'Reading the messages…'}</Notice>;
  if (!list.query) return <Notice>Press Read to look at the messages.</Notice>;
  if (list.unfinished) return <Notice action={<button type="button" onClick={list.more} className={plainButtonClass}>Search on</button>}>Nothing was found in the first {countText(list.scanned)} messages.</Notice>;
  return <Notice>{filtered ? `None of the ${countText(list.scanned)} messages has this text.` : 'There are no messages here.'}</Notice>;
}

const Line = ({ warning = false, children }: { warning?: boolean; children: string }) => (
  <p className={`flex shrink-0 items-start gap-1.5 border-b border-(--c-252a33) px-3 py-1.5 text-[11.5px] ${warning ? 'text-amber-300/90' : 'text-(--c-858d9b)'}`}>
    {warning ? <AlertTriangle size={12} className="mt-0.5 shrink-0" /> : <Info size={12} className="mt-0.5 shrink-0" />}
    <span className="min-w-0 whitespace-pre-wrap break-words">{children}</span>
  </p>
);

interface RowProps {
  message: MessagingMessage;
  index: number;
  selected: boolean;
  /** The list has a column to choose messages. */
  checkable: boolean;
  checked: boolean;
  sentBack: boolean;
  partitions: boolean;
  keys: boolean;
  onSelect: (id: string) => void;
  onCheck: (id: string, on: boolean) => void;
}

/** Drawn again only when something of it changes: a live list can have a thousand of them. */
const Row = memo(
  function Row({ message, index, selected, checkable, checked, sentBack, partitions, keys, onSelect, onCheck }: RowProps) {
    return (
      <tr data-index={index} aria-selected={selected} onClick={() => onSelect(message.id)} className={`cursor-default border-b border-(--c-1a1e27) ${selected ? 'bg-(--c-252a34)' : 'hover:bg-(--c-171b24)'}`}>
        {checkable && (
          <td className={cellClass} onClick={(event) => event.stopPropagation()}>
            {message.failure?.destination && <input type="checkbox" aria-label={`Choose message ${message.id}`} checked={checked} onChange={(event) => onCheck(message.id, event.target.checked)} />}
          </td>
        )}
        <td className={`${cellClass} tabular-nums text-(--c-858d9b)`}>{timeText(message.timestamp)}</td>
        {partitions && <td className={`${cellClass} truncate tabular-nums text-(--c-858d9b)`} title={`Partition ${message.partition}, offset ${message.offset}`}>{message.partition}:{message.offset}</td>}
        {keys && <td className={`${cellClass} truncate font-mono text-(--c-aab1bd)`}>{previewOf(message.key)}</td>}
        <td className={`${cellClass} truncate font-mono`}>
          {sentBack && <span className="mr-2 rounded bg-emerald-500/15 px-1 font-sans text-[10px] text-emerald-400">Sent back</span>}
          {message.failure && <span className="mr-2 font-sans text-amber-400">{message.failure.message ?? message.failure.type}</span>}
          {message.value ? <span className={message.value.encoding === 'text' ? 'text-(--c-d5d8df)' : 'text-amber-200/80'}>{previewOf(message.value)}</span> : <i className="text-(--c-626b7a)">no value</i>}
        </td>
        <td className={`${cellClass} text-right tabular-nums text-(--c-858d9b)`}>{sizeText(message.size)}</td>
      </tr>
    );
  },
  // The callbacks only pass on the id, and work on the newest state.
  (before, after) => (['message', 'index', 'selected', 'checkable', 'checked', 'sentBack'] as const).every((key) => before[key] === after[key]),
);

function PartitionsAndSettings({ detail }: { detail: MessagingDestinationDetail }) {
  const right = `${cellClass} text-right tabular-nums`;
  return (
    <div className="space-y-6 p-4">
      {detail.partitionList.length > 0 && (
        <table className="w-full max-w-[820px] border-collapse">
          <thead>
            <tr>
              {['Partition', 'Messages', 'First offset', 'Next offset', 'Leader', 'Replicas in sync'].map((name) => <th key={name} className={`${headCellClass} text-right`}>{name}</th>)}
            </tr>
          </thead>
          <tbody>
            {detail.partitionList.map((item) => (
              <tr key={item.partition} className="border-b border-(--c-1a1e27)">
                <td className={right}>{item.partition}</td>
                <td className={right}>{item.first !== null && item.end !== null ? countText(Number(BigInt(item.end) - BigInt(item.first))) : '–'}</td>
                <td className={right}>{item.first ?? '–'}</td>
                <td className={right}>{item.end ?? '–'}</td>
                <td className={`${right} ${item.leader === null ? 'text-red-400' : ''}`}>{item.leader ?? 'None'}</td>
                <td className={`${right} ${item.inSync < item.replicas ? 'text-amber-400' : ''}`}>{item.inSync} of {item.replicas}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {detail.properties.length > 0 && (
        <table className="w-full max-w-[820px] border-collapse">
          <thead>
            <tr>
              <th className={headCellClass}>Setting</th>
              <th className={headCellClass}>Value</th>
            </tr>
          </thead>
          <tbody>
            {detail.properties.map(({ name, value }) => {
              const hint = propertyHint(name, value);
              return (
                <tr key={name} className="border-b border-(--c-1a1e27)">
                  <td className={`${cellClass} font-mono text-(--c-aab1bd)`}>{name}</td>
                  <td className={cellClass}>{value}{hint && <span className="ml-2 text-(--c-626b7a)">{hint}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
