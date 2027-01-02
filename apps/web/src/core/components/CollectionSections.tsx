import { useCallback, useState, type DragEvent, type ReactNode } from 'react';

import { ChevronRight, Pencil, Plus, Trash2 } from '../icons';
import { COLLECTION_DRAG_TYPE, ITEM_DRAG_TYPE, type SidebarCollection } from '../lib/collections';
import type { MenuEntry } from '../lib/menu';
import { readStorage, writeStorage } from '../lib/storage';
import ContextMenu from './ContextMenu';

const UNGROUPED = 'ungrouped';

interface CollectionSectionsProps<T extends { id: string }> {
  collections: SidebarCollection[];
  /** The items to show (those that match, while searching); each is draggable with `ITEM_DRAG_TYPE` and its id. */
  items: T[];
  collectionOf: (item: T) => string | null;
  /** What an item is called, such as "connection". */
  noun: string;
  /** Where the closed collections are remembered. */
  storageKey: string;
  /** While searching, empty collections are hidden and all others shown expanded. */
  searching?: boolean;
  /** Opens the collection that holds this item. */
  reveal?: { id: string; nonce: number } | null;
  /** Items counted before the slash: "2/5". */
  isActive?: (item: T) => boolean;
  onAdd: (collectionId: string) => void;
  onEdit: (collection: SidebarCollection) => void;
  onDelete: (collection: SidebarCollection) => void;
  onMove: (itemId: string, collectionId: string | null) => void;
  onReorder: (orderedIds: string[]) => void;
  extraMenu?: (collection: SidebarCollection) => MenuEntry[];
  /** Draws the items of one collection. */
  children: (items: T[]) => ReactNode;
}

const hasType = (event: DragEvent, type: string) =>
  event.dataTransfer.types.includes(type);

const headerAction = 'rounded p-1 text-(--c-858d9b) hover:bg-white/10';

/**
 * Groups the items of a sidebar by collection. Items are moved between collections
 * by dragging; collection headers are reordered by dragging.
 */
export default function CollectionSections<T extends { id: string }>({
  collections,
  items,
  collectionOf,
  noun,
  storageKey,
  searching = false,
  reveal = null,
  isActive,
  onAdd,
  onEdit,
  onDelete,
  onMove,
  onReorder,
  extraMenu,
  children,
}: CollectionSectionsProps<T>) {
  const capitalized = noun[0].toUpperCase() + noun.slice(1);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(
    null,
  );
  const closeMenu = useCallback(() => setMenu(null), []);
  const [collapsed, setCollapsed] = useState<Set<string>>(
    () => new Set(readStorage<string[]>(storageKey, [])),
  );
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  // Open the collection that holds the item to show.
  const revealCollection = reveal ? (items.flatMap((item) => (item.id === reveal.id ? [collectionOf(item)] : []))[0] ?? null) : null;
  const [revealApplied, setRevealApplied] = useState<number | null>(null);
  if (reveal && revealApplied !== reveal.nonce) {
    setRevealApplied(reveal.nonce);
    if (revealCollection && collapsed.has(revealCollection)) {
      const next = new Set(collapsed);
      next.delete(revealCollection);
      writeStorage(storageKey, [...next]);
      setCollapsed(next);
    }
  }

  const toggle = (id: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writeStorage(storageKey, [...next]);
      return next;
    });

  // Items whose collection no longer exists (deleted) count as ungrouped.
  const knownIds = new Set(collections.map((collection) => collection.id));
  const byCollection = new Map<string, T[]>();

  const keyOf = (item: T) => {
    const id = collectionOf(item);
    return id && knownIds.has(id) ? id : UNGROUPED;
  };
  for (const item of items) byCollection.set(keyOf(item), [...(byCollection.get(keyOf(item)) ?? []), item]);

  const ungrouped = byCollection.get(UNGROUPED) ?? [];

  // Without collections, a flat list.
  if (collections.length === 0) return children(ungrouped);

  /** Drop target behavior for a collection (or ungrouped). */
  const dropProps = (target: string) => ({
    onDragOver: (event: DragEvent) => {
      if (!hasType(event, ITEM_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (dropTarget !== target) setDropTarget(target);
    },
    onDragLeave: (event: DragEvent) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        setDropTarget((current) => (current === target ? null : current));
      }
    },
    onDrop: (event: DragEvent) => {
      const itemId = event.dataTransfer.getData(ITEM_DRAG_TYPE);
      setDropTarget(null);
      if (!itemId) return;
      event.preventDefault();

      const item = items.find(({ id }) => id === itemId);
      if (item && keyOf(item) !== target) onMove(itemId, target === UNGROUPED ? null : target);
    },
  });

  const reorderBefore = (draggedId: string, targetId: string) => {
    if (draggedId === targetId) return;

    const ids = collections.map((collection) => collection.id).filter((id) => id !== draggedId);
    ids.splice(ids.indexOf(targetId), 0, draggedId);
    onReorder(ids);
  };

  const collectionMenu = (collection: SidebarCollection, open: boolean): MenuEntry[] => {
    const index = collections.findIndex((item) => item.id === collection.id);
    const move = (offset: number) => {
      const ids = collections.map((item) => item.id);
      const [id] = ids.splice(index, 1);
      ids.splice(index + offset, 0, id);
      onReorder(ids);
    };

    return [
      { label: `New ${capitalized} Here…`, onSelect: () => onAdd(collection.id) },
      { separator: true },
      {
        label: open ? 'Collapse' : 'Expand',
        disabled: searching,
        onSelect: () => toggle(collection.id),
      },
      { label: 'Move Up', disabled: index <= 0, onSelect: () => move(-1) },
      {
        label: 'Move Down',
        disabled: index < 0 || index >= collections.length - 1,
        onSelect: () => move(1),
      },
      { separator: true },
      { label: 'Edit Collection…', onSelect: () => onEdit(collection) },
      ...(extraMenu?.(collection) ?? []),
      { label: 'Delete Collection…', onSelect: () => onDelete(collection) },
    ];
  };

  const visibleCollections = searching
    ? collections.filter((collection) => byCollection.has(collection.id))
    : collections;

  return (
    <div className="space-y-1.5">
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}

      {visibleCollections.map((collection) => {
        const members = byCollection.get(collection.id) ?? [];
        const open = searching || !collapsed.has(collection.id);
        const isTarget = dropTarget === collection.id;
        const color = collection.color ?? 'var(--c-858d9b)';
        const activeCount = isActive ? members.filter(isActive).length : 0;

        return (
          <section
            key={collection.id}
            aria-label={collection.name}
            {...dropProps(collection.id)}
            className={`rounded-lg transition-colors ${
              isTarget ? 'bg-blue-500/10 ring-1 ring-blue-500/40' : ''
            }`}
          >
            <div
              draggable
              onDragStart={(event) => {
                event.dataTransfer.setData(COLLECTION_DRAG_TYPE, collection.id);
                event.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(event) => {
                if (hasType(event, COLLECTION_DRAG_TYPE)) {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                }
              }}
              onDrop={(event) => {
                const draggedId = event.dataTransfer.getData(COLLECTION_DRAG_TYPE);
                if (!draggedId) return;
                event.preventDefault();
                event.stopPropagation();
                reorderBefore(draggedId, collection.id);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({
                  x: event.clientX,
                  y: event.clientY,
                  items: collectionMenu(collection, open),
                });
              }}
              className="group/collection relative flex items-center rounded-md hover:bg-white/[0.04]"
            >
              <button
                type="button"
                data-row
                onClick={() => toggle(collection.id)}
                aria-expanded={open}
                title={open ? 'Collapse collection' : 'Expand collection'}
                className="flex h-7 min-w-0 flex-1 items-center gap-2 px-1.5 text-left"
              >
                <ChevronRight
                  size={11}
                  className={`shrink-0 text-(--c-626b7a) transition-transform ${open ? 'rotate-90' : ''}`}
                />
                <span aria-hidden className="size-1.5 shrink-0 rounded-full opacity-80" style={{ background: color }} />
                <span className="truncate text-[10.5px] font-semibold uppercase tracking-[0.08em] text-(--c-9ca3af)">
                  {collection.name}
                </span>
                <span className="shrink-0 text-[10px] tabular-nums text-(--c-626b7a)">
                  {activeCount > 0 ? `${activeCount}/${members.length}` : members.length}
                </span>
              </button>

              <div className="pointer-events-none absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/collection:pointer-events-auto group-hover/collection:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
                <button
                  type="button"
                  title={`New ${noun} in this collection`}
                  onClick={() => onAdd(collection.id)}
                  className={`${headerAction} hover:text-emerald-400`}
                >
                  <Plus size={13} />
                </button>
                <button
                  type="button"
                  title="Edit collection"
                  onClick={() => onEdit(collection)}
                  className={`${headerAction} hover:text-blue-400`}
                >
                  <Pencil size={12} />
                </button>
                <button
                  type="button"
                  title="Delete collection"
                  onClick={() => onDelete(collection)}
                  className={`${headerAction} hover:text-red-400`}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>

            {open && (
              <div className="mt-0.5">
                {members.length > 0 ? (
                  children(members)
                ) : (
                  <p className="py-1.5 pl-[33px] text-[10.5px] text-(--c-626b7a)">
                    Drag {noun}s here
                  </p>
                )}
              </div>
            )}
          </section>
        );
      })}

      {(ungrouped.length > 0 || !searching) && (
        <section
          aria-label={`Ungrouped ${noun}s`}
          {...dropProps(UNGROUPED)}
          className={`rounded-lg transition-colors ${
            dropTarget === UNGROUPED ? 'bg-blue-500/10 ring-1 ring-blue-500/40' : ''
          }`}
        >
          <div className="flex h-7 items-center gap-2 px-1.5">
            <span aria-hidden className="w-[11px] shrink-0" />
            <span aria-hidden className="size-1.5 shrink-0 rounded-full border border-(--c-4b5563)" />
            <span className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-(--c-737d8d)">
              Ungrouped
            </span>
            <span className="text-[10px] tabular-nums text-(--c-626b7a)">{ungrouped.length}</span>
          </div>
          {ungrouped.length > 0 ? (
            children(ungrouped)
          ) : (
            <p className="pb-2 pl-[33px] pr-2 text-[10.5px] text-(--c-626b7a)">
              Drop a {noun} here to remove it from its collection
            </p>
          )}
        </section>
      )}
    </div>
  );
}
