import type { ManagedServer } from '@tiger-developer-platform/contracts';
import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';

import CollectionSections from '../../../core/components/CollectionSections';
import ContextMenu from '../../../core/components/ContextMenu';
import type { ItemCollections } from '../../../core/hooks/useItemCollections';
import { Ellipsis, FolderPlus, Plus, Server } from '../../../core/icons';
import { ITEM_DRAG_TYPE } from '../../../core/lib/collections';
import type { MenuEntry } from '../../../core/lib/menu';
import type { ServersCatalog } from '../useServersCatalog';
import { ProductIcon, ProgressBar, RunButton, StateDot, type ServerActions } from './ui';

interface ServersPanelProps extends ServerActions {
  catalog: ServersCatalog;
  groups: ItemCollections;
  activeId: string | null;
  menuOf: (server: ManagedServer) => MenuEntry[];
  onOpen: (server: ManagedServer) => void;
  onOverview: () => void;
  onNew: (collectionId?: string) => void;
}

const toolClass = 'flex flex-col items-center gap-0.5 rounded-md py-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200';

/** The servers, each with its state and a button that starts or stops it. */
export default function ServersPanel(props: ServersPanelProps) {
  const { catalog, groups, activeId, onOpen } = props;
  const { servers, error, watch } = catalog;
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  useEffect(() => watch(), [watch]);

  const openMenu = (event: MouseEvent, server: ManagedServer) => {
    event.preventDefault();
    const rect = event.type === 'click' ? event.currentTarget.getBoundingClientRect() : null;
    setMenu({ x: rect?.left ?? event.clientX, y: rect ? rect.bottom + 2 : event.clientY, items: props.menuOf(server) });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-row]')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    rows[at + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    event.preventDefault();
  };

  const row = (server: ManagedServer) => (
    <div
      key={server.id}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(ITEM_DRAG_TYPE, server.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onContextMenu={(event) => openMenu(event, server)}
      className={`group px-2 hover:bg-(--c-202530) focus-within:bg-(--c-202530) ${activeId === server.id ? 'bg-(--c-252a34)' : ''}`}
    >
      <div className="flex items-center gap-1">
        <button type="button" data-row onClick={() => onOpen(server)} title={server.problem ?? undefined} className="flex min-w-0 flex-1 items-center gap-2 py-1.5 text-left text-xs outline-none">
          <StateDot state={server.state} />
          <ProductIcon product={server.product} size={14} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-(--c-d5d8df)">{server.name}</span>
            <span className="block truncate text-[10.5px] text-(--c-737d8d)">localhost:{server.port}</span>
          </span>
        </button>
        <button type="button" aria-label={`Actions for ${server.name}`} onClick={(event) => openMenu(event, server)} className="shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white focus:opacity-100 group-hover:opacity-100">
          <Ellipsis size={14} />
        </button>
        <RunButton {...props} server={server} />
      </div>
      {server.progress && (
        <div className="flex pb-1.5 pl-4">
          <ProgressBar server={server} thin />
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      <div className="min-h-0 flex-1 overflow-y-auto py-2" onKeyDown={onKeyDown}>
        {error && (
          <div className="px-4 py-3 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={() => void catalog.reload()} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">Try again</button>
          </div>
        )}
        {servers?.length === 0 && <p className="px-4 py-3 text-[11px] leading-5 text-(--c-626b7a)">Install a server such as Kafka or PostgreSQL in the version you need, start it with one click and follow its log.</p>}
        {servers && (
          <CollectionSections
            {...groups}
            items={servers}
            collectionOf={(server) => server.collectionId}
            noun="server"
            storageKey="tiger.servers.collapsedCollections"
            isActive={(server) => server.state === 'running'}
            onAdd={props.onNew}
          >
            {(list) => list.map(row)}
          </CollectionSections>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-3 gap-1 border-t border-(--c-292d36) p-1.5">
        <button type="button" onClick={() => props.onNew()} className={toolClass}>
          <Plus size={15} />
          <span className="text-[10px]">New server</span>
        </button>
        <button type="button" onClick={groups.onNew} className={toolClass}>
          <FolderPlus size={15} />
          <span className="text-[10px]">Collection</span>
        </button>
        <button type="button" onClick={props.onOverview} className={toolClass}>
          <Server size={15} />
          <span className="text-[10px]">Overview</span>
        </button>
      </div>
    </div>
  );
}
