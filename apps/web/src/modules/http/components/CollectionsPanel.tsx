import { useEffect, useMemo, useState, type DragEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import type { HttpCollection, HttpCollectionNode, HttpCollectionsTree, HttpScenario } from '@tiger-developer-platform/contracts';

import ContextMenu from '../../../core/components/ContextMenu';
import { ChevronDown, ChevronRight, Ellipsis, Folder, FolderOpen, Plus, Search, Upload, X } from '../../../core/icons';
import type { MenuEntry } from '../../../core/lib/menu';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { createRequest } from '@tiger-developer-platform/http-engine/request';
import { METHOD_COLORS, methodShort } from '../../../core/lib/methodStyle';
import type { SettingsTarget } from './NodeSettingsDialog';

const NODE_DRAG_TYPE = 'application/x-tiger-http-node';
const COLLAPSED_KEY = 'tiger.http.collapsed';

/** Where a dragged node goes. */
export interface NodeTarget {
  collectionId: string;
  parentId: string | null;
  index?: number;
}

export interface CollectionsActions {
  open(node: HttpCollectionNode): void;
  newCollection(): Promise<string | null>;
  /** Opens the import dialog (our files, Postman, cURL). */
  import(): void;
  /** Opens the client certificates. */
  certificates(): void;
  /** Opens the export dialog for a collection or folder. */
  exportCollection(collection: HttpCollection): void;
  exportFolder(folder: HttpCollectionNode): void;
  /** Runs the requests of a collection (folderId null) or of a folder. */
  run(collectionId: string, folderId: string | null): void;
  /** Opens the variables and auth of a collection, or the auth of a folder. */
  settings(target: SettingsTarget): void;
  renameCollection(id: string, name: string): void;
  deleteCollection(collection: HttpCollection): void;
  newRequest(collectionId: string, parentId: string | null): void;
  newFolder(collectionId: string, parentId: string | null): Promise<string | null>;
  renameNode(id: string, name: string): void;
  duplicateNode(id: string): void;
  deleteNode(node: HttpCollectionNode): void;
  moveNode(id: string, target: NodeTarget): void;
  copyCurl(node: HttpCollectionNode): void;
  /**
   * Adds a request, or every request of a folder or collection in run order, as steps of a
   * scenario (null: a new scenario named after it).
   */
  addToScenario(target: ScenarioSource, scenario: HttpScenario | null): void;
}

/** A request, folder (nodeId) or whole collection (nodeId null) to add to a scenario. */
export interface ScenarioSource {
  collectionId: string;
  nodeId: string | null;
  name: string;
}

interface CollectionsPanelProps {
  tree: HttpCollectionsTree | null;
  error: string | null;
  /** Saved request open in the active tab. */
  activeNodeId: string | null;
  /** Saved requests with unsaved changes in a tab. */
  dirtyNodeIds: ReadonlySet<string>;
  actions: CollectionsActions;
  /** Saved scenarios, for "Add to Scenario". */
  scenarios: HttpScenario[] | null;
  onRetry: () => void;
  /** Receives the tree's commands for the panel header's buttons. */
  controlsRef: RefObject<CollectionsControls | null>;
}

/** Commands of the tree that the panel header runs. */
export interface CollectionsControls {
  /** Selects the opened request: opens its folders, scrolls to it and flashes it. */
  locate(): void;
  /** Creates a collection and starts renaming it. */
  newCollection(): Promise<void>;
}

const rowClass =
  'group flex h-7 w-full items-center gap-1.5 pr-1 text-left text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530)';
const iconButtonClass =
  'shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white group-hover:opacity-100 focus:opacity-100';

/** Saved requests: collections, folders and requests, with rename, move and context menus. */
export default function CollectionsPanel({ tree, error, activeNodeId, dirtyNodeIds, actions, scenarios, onRetry, controlsRef }: CollectionsPanelProps) {
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsedState] = useState<Set<string>>(() => new Set(readStorage<string[]>(COLLAPSED_KEY, [])));
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const setCollapsed = (id: string, value: boolean) =>
    setCollapsedState((current) => {
      const next = new Set(current);
      if (value) next.add(id);
      else next.delete(id);
      writeStorage(COLLAPSED_KEY, [...next]);
      return next;
    });
  const expand = (id: string) => setCollapsed(id, false);

  /** Children by parent ("collectionId:" for the top of a collection). */
  const children = useMemo(() => {
    const map = new Map<string, HttpCollectionNode[]>();
    for (const node of tree?.nodes ?? []) {
      const key = node.parentId ?? `${node.collectionId}:`;
      map.set(key, [...(map.get(key) ?? []), node]);
    }
    for (const list of map.values()) list.sort((a, b) => a.position - b.position);
    return map;
  }, [tree]);

  /** With a search: the nodes to show (matches and the folders they are in). */
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle || !tree) return null;
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    const shown = new Set<string>();
    for (const node of tree.nodes) {
      const url = node.request ? createRequest(node.request).url : '';
      if (!`${node.name} ${url}`.toLowerCase().includes(needle)) continue;
      for (let current: HttpCollectionNode | undefined = node; current; current = current.parentId ? byId.get(current.parentId) : undefined) {
        shown.add(current.id);
        shown.add(current.collectionId);
      }
    }
    return shown;
  }, [search, tree]);

  /** Shows the request of the active tab: opens the folders it is in, scrolls to it and flashes it. */
  const locateActive = () => {
    const byId = new Map((tree?.nodes ?? []).map((node) => [node.id, node]));
    const node = activeNodeId ? byId.get(activeNodeId) : undefined;
    if (!node) return;
    if (visible && !visible.has(node.id)) setSearch('');
    const above = new Set([node.collectionId]);
    for (let parent = node.parentId ? byId.get(node.parentId) : undefined; parent; parent = parent.parentId ? byId.get(parent.parentId) : undefined) {
      above.add(parent.id);
    }
    setCollapsedState((current) => {
      if (![...above].some((id) => current.has(id))) return current;
      const next = new Set([...current].filter((id) => !above.has(id)));
      writeStorage(COLLAPSED_KEY, [...next]);
      return next;
    });
    // After the opened folders render.
    requestAnimationFrame(() => {
      const element = document.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(node.id)}"]`);
      if (!element) return;
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
      element.focus({ preventScroll: true });
      element.classList.remove('tree-reveal');
      void element.offsetWidth;
      element.classList.add('tree-reveal');
    });
  };

  useEffect(() => {
    controlsRef.current = {
      locate: locateActive,
      newCollection: async () => {
        const id = await actions.newCollection();
        if (id) setRenaming(id);
      },
    };
    return () => {
      controlsRef.current = null;
    };
  });

  const openMenu = (event: MouseEvent, items: MenuEntry[]) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.type === 'click' ? (event.currentTarget as HTMLElement).getBoundingClientRect() : null;
    setMenu({ x: rect ? rect.left : event.clientX, y: rect ? rect.bottom + 2 : event.clientY, items });
  };

  const startNewFolder = async (collectionId: string, parentId: string | null) => {
    expand(parentId ?? collectionId);
    const id = await actions.newFolder(collectionId, parentId);
    if (id) setRenaming(id);
  };

  const containerMenu = (collectionId: string, parentId: string | null): MenuEntry[] => [
    {
      label: 'New Request',
      onSelect: () => {
        expand(parentId ?? collectionId);
        actions.newRequest(collectionId, parentId);
      },
    },
    { label: 'New Folder', onSelect: () => void startNewFolder(collectionId, parentId) },
  ];

  const collectionMenu = (collection: HttpCollection): MenuEntry[] => [
    ...containerMenu(collection.id, null),
    { separator: true },
    { label: 'Run Collection…', onSelect: () => actions.run(collection.id, null) },
    scenarioMenu({ collectionId: collection.id, nodeId: null, name: collection.name }),
    { label: 'Variables, Auth and Script…', onSelect: () => actions.settings({ kind: 'collection', collection }) },
    { label: 'Export…', onSelect: () => actions.exportCollection(collection) },
    { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(collection.id) },
    { label: 'Delete', onSelect: () => actions.deleteCollection(collection) },
  ];

  const scenarioMenu = (source: ScenarioSource): MenuEntry => ({
    label: 'Add to Scenario',
    onSelect: () => {},
    submenu: [
      { label: 'New Scenario', onSelect: () => actions.addToScenario(source, null) },
      ...(scenarios?.length
        ? [
            { separator: true } satisfies MenuEntry,
            ...[...scenarios]
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((scenario) => ({ label: scenario.name, onSelect: () => actions.addToScenario(source, scenario) })),
          ]
        : []),
    ],
  });

  const nodeMenu = (node: HttpCollectionNode): MenuEntry[] => [
    ...(node.kind === 'folder'
      ? [
          ...containerMenu(node.collectionId, node.id),
          { separator: true } satisfies MenuEntry,
          { label: 'Run Folder…', onSelect: () => actions.run(node.collectionId, node.id) } satisfies MenuEntry,
          scenarioMenu({ collectionId: node.collectionId, nodeId: node.id, name: node.name }),
          { label: 'Auth and Script…', onSelect: () => actions.settings({ kind: 'folder', folder: node }) } satisfies MenuEntry,
          { label: 'Export…', onSelect: () => actions.exportFolder(node) } satisfies MenuEntry,
        ]
      : [
          { label: 'Open', onSelect: () => actions.open(node) },
          { label: 'Copy as cURL', onSelect: () => actions.copyCurl(node) },
          scenarioMenu({ collectionId: node.collectionId, nodeId: node.id, name: node.name }),
          { separator: true } satisfies MenuEntry,
        ]),
    { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(node.id) },
    { label: 'Duplicate', onSelect: () => actions.duplicateNode(node.id) },
    { label: 'Delete', onSelect: () => actions.deleteNode(node) },
  ];

  // -------------------------------------------------------------------------
  // Drag and drop: onto a collection or folder = into it; onto a request = before it.
  // -------------------------------------------------------------------------

  const dragProps = (node: HttpCollectionNode) => ({
    draggable: renaming !== node.id,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.setData(NODE_DRAG_TYPE, node.id);
      event.dataTransfer.effectAllowed = 'move';
    },
  });

  const dropProps = (id: string, target: NodeTarget) => ({
    onDragOver: (event: DragEvent) => {
      if (!event.dataTransfer.types.includes(NODE_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      if (dropTarget !== id) setDropTarget(id);
    },
    onDragLeave: () => setDropTarget((current) => (current === id ? null : current)),
    onDrop: (event: DragEvent) => {
      const dragged = event.dataTransfer.getData(NODE_DRAG_TYPE);
      setDropTarget(null);
      if (!dragged || dragged === id) return;
      event.preventDefault();
      if (target.parentId === null) expand(target.collectionId);
      else expand(target.parentId);
      actions.moveNode(dragged, target);
    },
  });

  // -------------------------------------------------------------------------
  // Rows
  // -------------------------------------------------------------------------

  const nameEditor = (value: string, commit: (name: string) => void) => (
    <input
      autoFocus
      defaultValue={value}
      aria-label="Name"
      onFocus={(event) => event.target.select()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          event.currentTarget.value = value;
          event.currentTarget.blur();
        }
      }}
      onBlur={(event) => {
        const name = event.target.value.trim();
        setRenaming(null);
        if (name && name !== value) commit(name);
      }}
      className="h-5 min-w-0 flex-1 rounded border border-blue-500 bg-(--c-111318) px-1 text-xs text-white outline-none"
    />
  );

  const renderNodes = (collectionId: string, parentId: string | null, depth: number): ReactNode =>
    (children.get(parentId ?? `${collectionId}:`) ?? [])
      .filter((node) => !visible || visible.has(node.id))
      .map((node, index) => {
        const indent = { paddingLeft: 8 + depth * 14 };
        const highlight = dropTarget === node.id ? 'bg-blue-500/15' : '';
        if (node.kind === 'folder') {
          const open = Boolean(visible) || !collapsed.has(node.id);
          return (
            <li key={node.id}>
              <div
                role="treeitem"
                aria-expanded={open}
                tabIndex={0}
                className={`${rowClass} cursor-pointer ${highlight}`}
                style={indent}
                onClick={() => setCollapsed(node.id, open)}
                onKeyDown={(event) => {
                  if (event.key === 'F2') setRenaming(node.id);
                  if (event.key === 'Enter') setCollapsed(node.id, open);
                }}
                onContextMenu={(event) => openMenu(event, nodeMenu(node))}
                {...dragProps(node)}
                {...dropProps(node.id, { collectionId, parentId: node.id })}
              >
                {open ? <ChevronDown size={12} className="shrink-0 text-(--c-626b7a)" /> : <ChevronRight size={12} className="shrink-0 text-(--c-626b7a)" />}
                {open ? <FolderOpen size={13} className="shrink-0 text-amber-300/80" /> : <Folder size={13} className="shrink-0 text-amber-300/80" />}
                {renaming === node.id ? (
                  nameEditor(node.name, (name) => actions.renameNode(node.id, name))
                ) : (
                  <span className="min-w-0 flex-1 truncate text-(--c-c4c9d2)">{node.name}</span>
                )}
                <button type="button" title="More actions" aria-label={`Actions for ${node.name}`} className={iconButtonClass} onClick={(event) => openMenu(event, nodeMenu(node))}>
                  <Ellipsis size={13} />
                </button>
              </div>
              {open && <ul role="group">{renderNodes(collectionId, node.id, depth + 1)}</ul>}
            </li>
          );
        }
        const request = createRequest(node.request);
        const active = node.id === activeNodeId;
        return (
          <li key={node.id}>
            <div
              role="treeitem"
              aria-selected={active}
              data-node-id={node.id}
              tabIndex={0}
              title={`${request.method} ${request.url || '(no URL)'}`}
              className={`${rowClass} cursor-pointer ${active ? 'bg-blue-500/10' : ''} ${highlight}`}
              style={{ paddingLeft: 8 + depth * 14 + 14 }}
              onClick={() => actions.open(node)}
              onKeyDown={(event) => {
                if (event.key === 'F2') setRenaming(node.id);
                if (event.key === 'Enter') actions.open(node);
              }}
              onContextMenu={(event) => openMenu(event, nodeMenu(node))}
              {...dragProps(node)}
              {...dropProps(node.id, { collectionId, parentId, index })}
            >
              <span className={`w-7 shrink-0 font-mono text-[9.5px] font-bold ${METHOD_COLORS[request.method]}`}>
                {methodShort(request.method)}
              </span>
              {renaming === node.id ? (
                nameEditor(node.name, (name) => actions.renameNode(node.id, name))
              ) : (
                <span className={`min-w-0 flex-1 truncate ${active ? 'text-white' : 'text-(--c-c4c9d2)'}`}>{node.name}</span>
              )}
              {dirtyNodeIds.has(node.id) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />}
              <button type="button" title="More actions" aria-label={`Actions for ${node.name}`} className={iconButtonClass} onClick={(event) => openMenu(event, nodeMenu(node))}>
                <Ellipsis size={13} />
              </button>
            </div>
          </li>
        );
      });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-3 pb-2">
        <div className="flex items-center gap-2 rounded-lg border border-(--c-2b303b) bg-(--c-111318) px-2.5 focus-within:border-blue-500/70">
          <Search size={13} className="shrink-0 text-(--c-626b7a)" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search requests"
            aria-label="Search requests"
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-(--c-626b7a) hover:text-white">
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {error && (
          <div className="px-4 py-6 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={onRetry} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">
              Try again
            </button>
          </div>
        )}
        {tree && tree.collections.length === 0 && (
          <div className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">
            Collections keep requests you save (Ctrl+S) in folders.
            <button
              type="button"
              onClick={async () => {
                const id = await actions.newCollection();
                if (id) setRenaming(id);
              }}
              className="mx-auto mt-3 flex items-center gap-1 rounded-md border border-(--c-343a46) px-2.5 py-1 text-(--c-c4c9d2) hover:bg-(--c-252a34)"
            >
              <Plus size={12} />
              New collection
            </button>
            <button
              type="button"
              onClick={actions.import}
              className="mx-auto mt-2 flex items-center gap-1 text-(--c-858d9b) underline-offset-2 hover:text-white hover:underline"
            >
              <Upload size={12} />
              Import a file, Postman export or cURL
            </button>
          </div>
        )}
        {visible && visible.size === 0 && <p className="px-4 py-6 text-center text-xs text-(--c-626b7a)">No request matches.</p>}

        <ul role="tree" aria-label="Collections">
          {(tree?.collections ?? [])
            .filter((collection) => !visible || visible.has(collection.id))
            .map((collection) => {
              const open = Boolean(visible) || !collapsed.has(collection.id);
              return (
                <li key={collection.id}>
                  <div
                    role="treeitem"
                    aria-expanded={open}
                    tabIndex={0}
                    className={`${rowClass} cursor-pointer pl-2 font-medium ${dropTarget === collection.id ? 'bg-blue-500/15' : ''}`}
                    onClick={() => setCollapsed(collection.id, open)}
                    onKeyDown={(event) => {
                      if (event.key === 'F2') setRenaming(collection.id);
                      if (event.key === 'Enter') setCollapsed(collection.id, open);
                    }}
                    onContextMenu={(event) => openMenu(event, collectionMenu(collection))}
                    {...dropProps(collection.id, { collectionId: collection.id, parentId: null })}
                  >
                    {open ? <ChevronDown size={12} className="shrink-0 text-(--c-737d8d)" /> : <ChevronRight size={12} className="shrink-0 text-(--c-737d8d)" />}
                    {renaming === collection.id ? (
                      nameEditor(collection.name, (name) => actions.renameCollection(collection.id, name))
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-(--c-e5e7eb)">{collection.name}</span>
                    )}
                    <button
                      type="button"
                      title="New request"
                      aria-label={`New request in ${collection.name}`}
                      className={iconButtonClass}
                      onClick={(event) => {
                        event.stopPropagation();
                        expand(collection.id);
                        actions.newRequest(collection.id, null);
                      }}
                    >
                      <Plus size={13} />
                    </button>
                    <button
                      type="button"
                      title="More actions"
                      aria-label={`Actions for ${collection.name}`}
                      className={iconButtonClass}
                      onClick={(event) => openMenu(event, collectionMenu(collection))}
                    >
                      <Ellipsis size={13} />
                    </button>
                  </div>
                  {open && (
                    <ul role="group">
                      {renderNodes(collection.id, null, 1)}
                      {!visible && !(children.get(`${collection.id}:`)?.length) && (
                        <li className="py-1 pl-9 text-[11px] text-(--c-4b5563)">Empty</li>
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
        </ul>
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
