import type { MessagingConnection, MessagingDestination } from '@tiger-developer-platform/contracts';
import { useState, type KeyboardEvent, type MouseEvent } from 'react';

import CollectionSections from '../../../core/components/CollectionSections';
import ContextMenu from '../../../core/components/ContextMenu';
import { AlertTriangle, ChevronDown, ChevronRight, Ellipsis, FolderPlus, Inbox, Loader2, Lock, MessageSquareText, Network, Plus, Search, Send, Users } from '../../../core/icons';
import type { ItemCollections } from '../../../core/hooks/useItemCollections';
import { ITEM_DRAG_TYPE } from '../../../core/lib/collections';
import { ENVIRONMENTS } from '../../../core/lib/environments';
import type { MenuEntry } from '../../../core/lib/menu';
import { countText, shortCount } from '../lib/format';
import type { LoadedDestinations, MessagingCatalog } from '../useMessagingCatalog';

interface MessagingPanelProps {
  catalog: MessagingCatalog;
  groups: ItemCollections;
  /** What the active tab shows. */
  active: { connectionId: string | null; destination: string | null; groups: boolean } | null;
  onNewConnection: (collectionId?: string) => void;
  onEditConnection: (connection: MessagingConnection) => void;
  onRemoveConnection: (connection: MessagingConnection) => void;
  onOpenDestination: (connectionId: string, destination: string) => void;
  onOpenGroups: (connectionId: string) => void;
  onCompose: (connectionId: string | null, destination?: string) => void;
  onNewDestination: (connection: MessagingConnection) => void;
}

const rowClass = 'flex min-w-0 flex-1 items-center gap-2 py-1 pr-2 text-left text-xs outline-none';
const lineClass = 'group flex items-center pr-2 hover:bg-(--c-202530) focus-within:bg-(--c-202530)';
/** More rows than this are found with the search. */
const MAX_ROWS = 500;

/** The brokers, and the topics and queues in them. */
export default function MessagingPanel(props: MessagingPanelProps) {
  const { catalog, groups, active } = props;
  const { connections, error, destinations } = catalog;
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);

  const toggle = (id: string) => {
    const next = new Set(open);
    if (!next.delete(id)) {
      next.add(id);
      if (!destinations[id]?.items) void catalog.load(id);
    }
    setOpen(next);
  };
  const refresh = (id: string) => {
    setOpen(new Set(open).add(id));
    void catalog.load(id);
  };
  const openMenu = (event: MouseEvent, items: MenuEntry[]) => {
    event.preventDefault();
    const rect = event.type === 'click' ? event.currentTarget.getBoundingClientRect() : null;
    setMenu({ x: rect?.left ?? event.clientX, y: rect ? rect.bottom + 2 : event.clientY, items });
  };
  const connectionMenu = (connection: MessagingConnection): MenuEntry[] => [
    { label: 'Refresh', onSelect: () => refresh(connection.id) },
    { label: 'New Message…', disabled: connection.readOnly, onSelect: () => props.onCompose(connection.id) },
    ...(connection.capabilities.create ? [{ label: 'New Topic…', disabled: connection.readOnly, onSelect: () => props.onNewDestination(connection) }] : []),
    ...(connection.capabilities.groups ? [{ label: 'Consumer Groups', onSelect: () => props.onOpenGroups(connection.id) }] : []),
    { separator: true },
    groups.moveEntry(connection),
    { label: 'Edit…', onSelect: () => props.onEditConnection(connection) },
    { label: 'Delete', onSelect: () => props.onRemoveConnection(connection) },
  ];
  const destinationMenu = (connection: MessagingConnection, { name }: MessagingDestination): MenuEntry[] => [
    { label: 'Open', onSelect: () => props.onOpenDestination(connection.id, name) },
    { label: 'New Message…', disabled: connection.readOnly, onSelect: () => props.onCompose(connection.id, name) },
    { separator: true },
    { label: 'Copy Name', onSelect: () => void navigator.clipboard.writeText(name) },
  ];

  const needle = search.trim().toLowerCase();

  /** Up and down move between the rows, left and right close and open a connection. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-row]')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const expanded = rows[at].getAttribute('aria-expanded');
    if (event.key === 'ArrowDown') rows[at + 1]?.focus();
    else if (event.key === 'ArrowUp') rows[at - 1]?.focus();
    else if ((event.key === 'ArrowRight' && expanded === 'false') || (event.key === 'ArrowLeft' && expanded === 'true')) rows[at].click();
    else return;
    event.preventDefault();
  };

  const section = (connection: MessagingConnection) => {
    const expanded = open.has(connection.id);
    const loaded = destinations[connection.id];
    const info = connection.environment ? ENVIRONMENTS[connection.environment] : null;
    return (
      <section key={connection.id} aria-label={connection.name}>
        <div
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(ITEM_DRAG_TYPE, connection.id);
            event.dataTransfer.effectAllowed = 'move';
          }}
          className={lineClass}
          onContextMenu={(event) => openMenu(event, connectionMenu(connection))}
        >
          <button type="button" data-row aria-expanded={expanded} onClick={() => toggle(connection.id)} title={connection.settings.brokers.join('\n')} className={`${rowClass} pl-2 font-medium text-(--c-d5d8df)`}>
            {expanded ? <ChevronDown size={13} className="shrink-0 text-(--c-626b7a)" /> : <ChevronRight size={13} className="shrink-0 text-(--c-626b7a)" />}
            <Network size={14} className="shrink-0" style={{ color: info?.color ?? '#a78bfa' }} />
            <span className="truncate">{connection.name}</span>
            {connection.readOnly && <Lock size={11} className="shrink-0 text-amber-400" aria-label="Read-only" />}
            {info && <span className="shrink-0 rounded px-1 text-[9px] font-semibold" style={{ color: info.color, backgroundColor: `${info.color}22` }}>{info.short}</span>}
            {loaded?.loading && <Loader2 size={11} className="shrink-0 animate-spin text-blue-400" />}
          </button>
          {canCreate(connection) && (
            <button type="button" aria-label={`New topic in ${connection.name}`} title="New topic" onClick={() => props.onNewDestination(connection)} className={hoverButtonClass}>
              <Plus size={14} />
            </button>
          )}
          <MenuButton label={`Actions for ${connection.name}`} onClick={(event) => openMenu(event, connectionMenu(connection))} />
        </div>
        {expanded && (
          <Destinations
            connection={connection}
            loaded={loaded}
            needle={needle}
            active={active?.connectionId === connection.id ? active : null}
            onNew={() => props.onNewDestination(connection)}
            onRetry={() => void catalog.load(connection.id)}
            onGroups={() => props.onOpenGroups(connection.id)}
            onOpen={(name) => props.onOpenDestination(connection.id, name)}
            onMenu={(event, destination) => openMenu(event, destinationMenu(connection, destination))}
          />
        )}
      </section>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      <div className="shrink-0 px-2 py-2">
        <div className="flex h-7 items-center gap-1.5 rounded-md border border-(--c-2b303b) bg-(--c-171b24) px-2 focus-within:border-blue-500">
          <Search size={12} className="shrink-0 text-(--c-626b7a)" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search topics" aria-label="Search topics" className="min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5260)" />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2" onKeyDown={onKeyDown}>
        {error && (
          <div className="px-4 py-3 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={() => void catalog.reload()} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">Try again</button>
          </div>
        )}
        {connections?.length === 0 && <p className="px-4 py-3 text-[11px] leading-5 text-(--c-626b7a)">Connect to a Kafka cluster to see its topics and consumer groups, look at messages and send new ones.</p>}
        {connections && (
          <CollectionSections {...groups} items={connections} collectionOf={(connection) => connection.collectionId} noun="connection" storageKey="tiger.messaging.collapsedCollections" searching={needle.length > 0} onAdd={props.onNewConnection}>
            {(list) => list.map(section)}
          </CollectionSections>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-3 gap-1 border-t border-(--c-292d36) p-1.5">
        <button type="button" onClick={() => props.onNewConnection()} className={toolClass}>
          <Plus size={15} />
          <span className="text-[10px]">Connection</span>
        </button>
        <button type="button" onClick={groups.onNew} className={toolClass}>
          <FolderPlus size={15} />
          <span className="text-[10px]">Collection</span>
        </button>
        <button type="button" disabled={!connections?.some((connection) => !connection.readOnly)} onClick={() => props.onCompose(active?.connectionId ?? null, active?.destination ?? undefined)} className={toolClass}>
          <Send size={15} />
          <span className="text-[10px]">New message</span>
        </button>
      </div>
    </div>
  );
}

const toolClass = 'flex flex-col items-center gap-0.5 rounded-md py-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200 disabled:opacity-40';

const hoverButtonClass = 'shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white focus:opacity-100 group-hover:opacity-100';
const canCreate = ({ capabilities, readOnly }: MessagingConnection) => capabilities.create && !readOnly;

const MenuButton = ({ label, onClick }: { label: string; onClick: (event: MouseEvent) => void }) => (
  <button type="button" aria-label={label} onClick={onClick} className={hoverButtonClass}>
    <Ellipsis size={14} />
  </button>
);

interface DestinationsProps {
  connection: MessagingConnection;
  loaded: LoadedDestinations | undefined;
  needle: string;
  active: MessagingPanelProps['active'];
  onNew: () => void;
  onRetry: () => void;
  onGroups: () => void;
  onOpen: (name: string) => void;
  onMenu: (event: MouseEvent, destination: MessagingDestination) => void;
}

function Destinations({ connection, loaded, needle, active, onNew, onRetry, onGroups, onOpen, onMenu }: DestinationsProps) {
  const found = (loaded?.items ?? []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
  return (
    <div className="pb-1">
      {connection.capabilities.groups && (
        <div className={lineClass}>
          <button type="button" data-row onClick={onGroups} className={`${rowClass} pl-7 text-(--c-aab1bd) ${active?.groups ? 'bg-(--c-252a34)' : ''}`}>
            <Users size={13} className="shrink-0 text-(--c-737d8d)" />
            Consumer groups
          </button>
        </div>
      )}
      {loaded?.error && (
        <div className="py-1.5 pl-7 pr-3 text-[11px] leading-4 text-red-300">
          <span className="whitespace-pre-wrap break-words">{loaded.error}</span>
          <button type="button" onClick={onRetry} className="mt-1 block text-(--c-9ca3af) underline hover:text-white">Try again</button>
        </div>
      )}
      {loaded?.items && found.length === 0 && (
        <div className="py-1 pl-7 pr-3 text-[11px] text-(--c-626b7a)">
          {needle ? 'Nothing matches.' : 'There are no topics, or the user may not see them.'}
          {!needle && canCreate(connection) && <button type="button" onClick={onNew} className="mt-1 block text-blue-400 hover:underline">New topic…</button>}
        </div>
      )}
      {found.slice(0, MAX_ROWS).map((item) => (
        <div key={item.name} className={lineClass} onContextMenu={(event) => onMenu(event, item)}>
          <button
            type="button"
            data-row
            onClick={() => onOpen(item.name)}
            title={`${item.name}${item.deadLetter ? '\nError queue: messages that could not be processed' : ''}\n${countText(item.messages)} messages${item.partitions ? `, ${item.partitions} partition${item.partitions === 1 ? '' : 's'}` : ''}`}
            className={`${rowClass} pl-7 text-(--c-d5d8df) ${active?.destination === item.name ? 'bg-(--c-252a34)' : ''}`}
          >
            {item.deadLetter ? (
              <AlertTriangle size={13} className={`shrink-0 ${item.messages ? 'text-amber-400' : 'text-(--c-737d8d)'}`} />
            ) : item.kind === 'queue' ? (
              <Inbox size={13} className="shrink-0 text-sky-400" />
            ) : (
              <MessageSquareText size={13} className="shrink-0 text-violet-400" />
            )}
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {item.messages !== null && <span className="shrink-0 text-[10.5px] tabular-nums text-(--c-626b7a)">{shortCount(item.messages)}</span>}
          </button>
          <MenuButton label={`Actions for ${item.name}`} onClick={(event) => onMenu(event, item)} />
        </div>
      ))}
      {found.length > MAX_ROWS && <p className="py-1 pl-7 text-[11px] text-(--c-626b7a)">{countText(found.length - MAX_ROWS)} more; search to find them.</p>}
    </div>
  );
}
