import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Pin, Plus, X } from '../icons';

import type { MenuEntry } from '../lib/menu';
import type { BaseTab, TabPresentation } from '../workbench/types';
import ContextMenu from './ContextMenu';

interface TabsBarProps {
  tabs: BaseTab[];
  /** Name, icon and markers of a tab (from the module that owns it). */
  present: (tab: BaseTab) => TabPresentation;
  activeTabId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  /** "+" at the end of the bar. */
  onNewTab: () => void;
  /** Moves a tab to a new position (drag and drop). */
  onMove?: (id: string, toIndex: number) => void;
  /** Renames a tab (double-click or the context menu). */
  onRename?: (id: string, title: string) => void;
  onUnpin?: (id: string) => void;
  /** Context menu entries of a tab (after Rename). */
  menuFor?: (tab: BaseTab) => MenuEntry[];
  /** Split editor: false for the group without the focus (its active tab is dimmed). */
  focused?: boolean;
  /** A tab dragged from the other group was dropped here, at this position. */
  onReceive?: (id: string, toIndex: number) => void;
  /** A tab was dragged out of the window: open it in a new window at this screen point. */
  onDetach?: (id: string, position: { x: number; y: number }) => void;
  /** Buttons at the right end of the bar. */
  actions?: ReactNode;
}

/** Drag data type of tabs (also read by the split editor drop zones). */
export const TAB_DRAG_TYPE = 'application/x-tiger-tab';

const isTabDrag = (event: DragEvent) => event.dataTransfer.types.includes(TAB_DRAG_TYPE);

/** Whether a drag ended outside the window (screen coordinates). */
function droppedOutside(event: DragEvent): boolean {
  const { screenX: x, screenY: y } = event;
  if (x === 0 && y === 0) return false;
  return (
    x < window.screenX ||
    y < window.screenY ||
    x > window.screenX + window.outerWidth ||
    y > window.screenY + window.outerHeight
  );
}

export default function TabsBar({
  tabs,
  present,
  activeTabId,
  onSelect,
  onClose,
  onNewTab,
  onMove,
  onRename,
  onUnpin,
  menuFor,
  focused = true,
  onReceive,
  onDetach,
  actions,
}: TabsBarProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [dragId, setDragId] = useState<string | null>(null);
  /** Drop marker: before (left edge) or after (right edge) a tab. */
  const [dropAt, setDropAt] = useState<{ id: string; after: boolean } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; tab: BaseTab } | null>(null);

  // Keep the active tab visible when it changes (new tab, keyboard, explorer).
  useEffect(() => {
    if (!activeTabId) return;
    listRef.current
      ?.querySelector(`[data-tab-id="${CSS.escape(activeTabId)}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, tabs.length]);

  /** Only some tabs can be renamed: others are named after what they show. */
  const startRename = (tab: BaseTab) => {
    if (!onRename || !present(tab).renamable) return;
    setEditingId(tab.id);
    setDraft(present(tab).label);
  };

  const finishRename = (commit: boolean) => {
    if (commit && editingId && onRename) {
      const tab = tabs.find((item) => item.id === editingId);
      if (tab && draft.trim() !== present(tab).label) onRename(editingId, draft);
    }
    setEditingId(null);
  };

  /** Drop of a tab (from this bar or the other group's) before or after a tab; null target: at the end. */
  const drop = (draggedId: string, targetId: string | null, after: boolean) => {
    if (!draggedId || draggedId === targetId) return;
    const from = tabs.findIndex((tab) => tab.id === draggedId);
    let to = targetId === null ? tabs.length : tabs.findIndex((tab) => tab.id === targetId) + (after ? 1 : 0);
    if (from === -1) {
      onReceive?.(draggedId, to);
      return;
    }
    if (!onMove) return;
    if (from < to) to -= 1;
    if (to !== from) onMove(draggedId, to);
  };

  return (
    <div
      className="h-9 shrink-0 flex items-center border-b border-(--c-292d36) bg-(--c-171a21)"
      // Dropping on the bar outside the tabs moves the tab to the end.
      onDragOver={(event) => {
        if (!isTabDrag(event) || (event.target as Element).closest('[data-tab-id]')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      }}
      onDrop={(event) => {
        if (!isTabDrag(event) || (event.target as Element).closest('[data-tab-id]')) return;
        event.preventDefault();
        drop(event.dataTransfer.getData(TAB_DRAG_TYPE), null, true);
        setDropAt(null);
        setDragId(null);
      }}
    >
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            ...(onRename && present(menu.tab).renamable
              ? [{ label: 'Rename…', onSelect: () => startRename(menu.tab) } satisfies MenuEntry]
              : []),
            ...(menuFor?.(menu.tab) ?? []),
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      <div
        ref={listRef}
        role="tablist"
        // No scrollbar in the bar: the wheel scrolls it sideways, and the active tab is kept in view.
        className="flex h-full min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
        onWheel={(event) => {
          // A vertical wheel scrolls the tab strip sideways.
          if (event.deltaY && !event.deltaX && listRef.current) listRef.current.scrollLeft += event.deltaY;
        }}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const presentation = present(tab);
          const environment = presentation.environment;
          const envColor = environment?.color;
          const baseTitle = presentation.tooltip;
          const badges = [environment?.label, presentation.readOnly ? 'read-only' : null, tab.pinned ? 'pinned' : null].filter(
            Boolean,
          );
          const editing = editingId === tab.id;
          const marker = dropAt?.id === tab.id && dragId !== tab.id ? dropAt : null;
          // Line along the top: the focus accent on the active tab, else the connection's environment color.
          const topLine = active ? (envColor ?? (focused ? 'var(--color-blue-500)' : 'var(--c-596273)')) : envColor;

          return (
            <div
              key={tab.id}
              data-tab-id={tab.id}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              draggable={Boolean(onMove) && !editing}
              onDragStart={(event) => {
                event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
                event.dataTransfer.effectAllowed = 'move';
                setDragId(tab.id);
              }}
              onDragOver={(event) => {
                if (!isTabDrag(event)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const rect = event.currentTarget.getBoundingClientRect();
                const after = event.clientX > rect.left + rect.width / 2;
                if (dropAt?.id !== tab.id || dropAt.after !== after) setDropAt({ id: tab.id, after });
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDropAt((current) => (current?.id === tab.id ? null : current));
                }
              }}
              onDrop={(event) => {
                event.preventDefault();
                const dragged = event.dataTransfer.getData(TAB_DRAG_TYPE);
                if (marker || (dragged && dragged !== tab.id)) drop(dragged, tab.id, marker?.after ?? false);
                setDropAt(null);
                setDragId(null);
              }}
              onDragEnd={(event) => {
                setDropAt(null);
                setDragId(null);
                // Dropped outside the window: the tab moves to a new window there.
                if (onDetach && event.dataTransfer.dropEffect === 'none' && droppedOutside(event)) {
                  onDetach(tab.id, { x: event.screenX, y: event.screenY });
                }
              }}
              onClick={() => onSelect(tab.id)}
              onDoubleClick={() => startRename(tab)}
              onContextMenu={(event) => {
                event.preventDefault();
                onSelect(tab.id);
                setMenu({ x: event.clientX, y: event.clientY, tab });
              }}
              onKeyDown={(event) => {
                if (editing) return;
                if (event.key === 'Enter' || event.key === ' ') onSelect(tab.id);
                if (event.key === 'F2') {
                  event.preventDefault();
                  startRename(tab);
                }
              }}
              onMouseDown={(event) => {
                // Close with a middle click.
                if (event.button === 1) {
                  event.preventDefault();
                  onClose(tab.id);
                }
              }}
              title={editing ? undefined : `${baseTitle}${badges.length ? ` (${badges.join(', ')})` : ''}\n${presentation.renamable ? 'Double-click to rename · ' : ''}Drag to reorder${onDetach ? ', or out of the window to open it in a new one' : ''}`}
              className={`group relative h-full max-w-[200px] shrink-0 pl-2.5 pr-1.5 flex items-center gap-1.5 border-r border-(--c-292d36) text-xs cursor-pointer select-none outline-none focus-visible:bg-(--c-1c2029) ${
                active ? `bg-(--c-111318) ${focused ? 'text-white' : 'text-gray-300'}` : 'text-gray-500 hover:bg-(--c-1c2029) hover:text-gray-300'
              } ${dragId === tab.id ? 'opacity-50' : ''}`}
              style={active && envColor ? { background: `linear-gradient(${envColor}1f, transparent 70%), var(--c-111318)` } : undefined}
            >
              {topLine && (
                <span
                  aria-hidden
                  className={`pointer-events-none absolute inset-x-0 top-0 ${active ? 'h-0.5' : 'h-px opacity-70'}`}
                  style={{ background: topLine }}
                />
              )}
              {marker && (
                <span
                  aria-hidden
                  className={`pointer-events-none absolute top-1 bottom-1 w-0.5 rounded bg-blue-500 ${marker.after ? '-right-px' : '-left-px'}`}
                />
              )}

              {presentation.icon}

              {editing ? (
                <input
                  autoFocus
                  value={draft}
                  aria-label="Tab name"
                  onFocus={(event) => {
                    // Select the name without the .sql extension, like file renames elsewhere.
                    const dot = event.target.value.toLowerCase().endsWith('.sql') ? event.target.value.length - 4 : event.target.value.length;
                    event.target.setSelectionRange(0, dot);
                  }}
                  onChange={(event) => setDraft(event.target.value)}
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Enter') finishRename(true);
                    if (event.key === 'Escape') finishRename(false);
                  }}
                  onBlur={() => finishRename(true)}
                  maxLength={200}
                  className="h-6 w-40 rounded border border-blue-500 bg-(--c-171b24) px-1.5 text-xs text-(--c-e5e7eb) outline-none"
                />
              ) : (
                <span className="min-w-0 flex-1 truncate">{presentation.label}</span>
              )}

              {environment && (
                <span
                  className="rounded px-1 text-[9px] font-semibold leading-4 tracking-wide"
                  style={{ color: environment.color, background: `${environment.color}26` }}
                >
                  {environment.short}
                </span>
              )}

              {presentation.markers}

              {tab.pinned ? (
                <button
                  type="button"
                  title="Unpin tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    onUnpin?.(tab.id);
                  }}
                  className="shrink-0 rounded p-0.5 text-gray-500 hover:bg-(--c-292e39) hover:text-white"
                >
                  <Pin size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  title="Close tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                  aria-label="Close tab"
                  // Shown on the active tab and on hover; the space stays so that names do not move.
                  className={`shrink-0 rounded p-0.5 text-gray-500 hover:bg-(--c-292e39) hover:text-white focus-visible:opacity-100 ${
                    active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                  }`}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={onNewTab}
        title="New tab"
        aria-label="New tab"
        className="mx-1 shrink-0 rounded p-1 text-gray-500 hover:bg-(--c-292e39) hover:text-white"
      >
        <Plus size={15} />
      </button>
      <span className="h-full flex-1" />
      {actions}
    </div>
  );
}
