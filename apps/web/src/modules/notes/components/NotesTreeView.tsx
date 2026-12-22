import type { NoteColor, NotePage, NotesTree } from '@tiger-developer-platform/contracts';
import { useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

import ContextMenu from '../../../core/components/ContextMenu';
import { ChevronDown, ChevronRight, Ellipsis, FileText, ListTodo, Notebook, Plus, Star } from '../../../core/icons';
import type { MenuEntry } from '../../../core/lib/menu';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { colorValue, NOTE_COLORS } from '../colors';
import { dropMove, pageTitle, subpagesOf, subtreeIds, type DropZone, type NoteRef } from '../lib/tree';
import type { NotesActions } from './NotesPanel';

const COLLAPSED_KEY = 'tiger.notes.collapsed';
const DRAG_TYPE = 'application/x-tiger-note';

interface NotesTreeViewProps {
  tree: NotesTree;
  activePageId: string | null;
  /** Id of the item being named. */
  renaming: string | null;
  onRenaming: (id: string | null) => void;
  actions: NotesActions;
}

interface Row {
  ref: NoteRef;
  name: string;
  depth: number;
  icon: ReactNode;
  expandable: boolean;
  menu: () => MenuEntry[];
  /** Click or Enter. */
  activate: () => void;
  /** The "+" of the row. */
  add?: { label: string; run: () => void };
  trailing?: ReactNode;
  pages: () => Set<string>;
  /** A copy of the row among the favorites: it is not dragged. */
  shortcut?: boolean;
}

/** Notebooks, sections and pages as a tree, with drag and drop. */
export default function NotesTreeView({ tree, activePageId, renaming, onRenaming, actions }: NotesTreeViewProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set(readStorage<string[]>(COLLAPSED_KEY, [])));
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [dragged, setDragged] = useState<NoteRef | null>(null);
  const [drop, setDrop] = useState<{ id: string; zone: DropZone } | null>(null);

  const setOpen = (id: string, open: boolean) => {
    const next = new Set(collapsed);
    if (open) next.delete(id);
    else next.add(id);
    setCollapsed(next);
    writeStorage(COLLAPSED_KEY, [...next]);
  };
  const toggle = (id: string) => setOpen(id, collapsed.has(id));

  const createSection = async (notebookId: string) => {
    setOpen(notebookId, true);
    const id = await actions.createSection(notebookId);
    if (id) onRenaming(id);
  };
  const createPage = (sectionId: string, parentId?: string) => {
    setOpen(parentId ?? sectionId, true);
    actions.createPage(sectionId, parentId);
  };

  const colorMenu = (kind: 'notebook' | 'section', id: string, current: NoteColor): MenuEntry => ({
    label: 'Color',
    onSelect: () => undefined,
    submenu: (Object.keys(NOTE_COLORS) as NoteColor[]).map((color) => ({
      label: NOTE_COLORS[color].label,
      checked: color === current,
      onSelect: () => actions.setColor(kind, id, color),
    })),
  });

  const pageRow = (page: NotePage, depth: number, shortcut = false): Row => {
    const ref: NoteRef = { kind: 'page', id: page.id };
    const pages = () => subtreeIds(tree.pages, page.id);
    return {
      ref,
      name: page.title,
      depth,
      shortcut,
      icon: shortcut ? <Star size={12} className="fill-amber-400 text-amber-400" /> : <FileText size={13} className="text-(--c-737d8d)" />,
      expandable: !shortcut && tree.pages.some((item) => item.parentId === page.id),
      activate: () => actions.open(page),
      add: shortcut ? undefined : { label: 'New subpage', run: () => createPage(page.sectionId, page.id) },
      trailing:
        page.openTasks > 0 ? (
          <span className="flex shrink-0 items-center gap-0.5 text-[10px] text-(--c-626b7a)" title={`${page.doneTasks} of ${page.openTasks + page.doneTasks} tasks done`}>
            <ListTodo size={10} />
            {page.doneTasks}/{page.openTasks + page.doneTasks}
          </span>
        ) : undefined,
      pages,
      menu: () => [
        { label: 'Open', onSelect: () => actions.open(page) },
        { label: 'New Subpage', onSelect: () => createPage(page.sectionId, page.id) },
        { separator: true },
        { label: page.favorite ? 'Remove from Favorites' : 'Add to Favorites', onSelect: () => actions.setFavorite(page, !page.favorite) },
        { label: 'Rename', shortcut: 'F2', onSelect: () => onRenaming(page.id) },
        { label: 'Duplicate', onSelect: () => actions.duplicate(page) },
        {
          label: 'Move to',
          onSelect: () => undefined,
          submenu: tree.sections.map((section) => ({
            label: `${tree.notebooks.find((notebook) => notebook.id === section.notebookId)?.name ?? ''} › ${section.name}`,
            disabled: section.id === page.sectionId && page.parentId === null,
            onSelect: () => actions.move({ kind: 'page', id: page.id, sectionId: section.id, parentId: null, beforeId: null }),
          })),
        },
        { label: 'Export…', onSelect: () => actions.exportFile(pageTitle(page.title), ref) },
        { separator: true },
        { label: 'Move to Trash', shortcut: 'Delete', onSelect: () => void actions.remove(ref, pageTitle(page.title), pages()) },
      ],
    };
  };

  /** Pages under `parentId`, with their open subpages. */
  const pageRows = (sectionId: string, parentId: string | null, depth: number): Row[] =>
    subpagesOf(tree.pages, sectionId, parentId).flatMap((page) => [pageRow(page, depth), ...(collapsed.has(page.id) ? [] : pageRows(sectionId, page.id, depth + 1))]);

  const rows: Row[] = tree.notebooks.flatMap((notebook) => {
    const sections = tree.sections.filter((section) => section.notebookId === notebook.id);
    const notebookPages = () => new Set(tree.pages.filter((page) => sections.some((section) => section.id === page.sectionId)).map((page) => page.id));
    const notebookRef: NoteRef = { kind: 'notebook', id: notebook.id };
    const notebookRow: Row = {
      ref: notebookRef,
      name: notebook.name,
      depth: 0,
      icon: <Notebook size={14} style={{ color: colorValue(notebook.color) }} />,
      expandable: true,
      activate: () => toggle(notebook.id),
      add: { label: 'New section', run: () => void createSection(notebook.id) },
      pages: notebookPages,
      menu: () => [
        { label: 'New Section', onSelect: () => void createSection(notebook.id) },
        { separator: true },
        { label: 'Rename', shortcut: 'F2', onSelect: () => onRenaming(notebook.id) },
        colorMenu('notebook', notebook.id, notebook.color),
        { separator: true },
        { label: 'Import Here…', onSelect: () => actions.importFile({ notebookId: notebook.id }) },
        { label: 'Export…', onSelect: () => actions.exportFile(notebook.name, notebookRef) },
        { separator: true },
        { label: 'Move to Trash', shortcut: 'Delete', onSelect: () => void actions.remove(notebookRef, notebook.name, notebookPages()) },
      ],
    };
    if (collapsed.has(notebook.id)) return [notebookRow];
    return [
      notebookRow,
      ...sections.flatMap((section): Row[] => {
        const ref: NoteRef = { kind: 'section', id: section.id };
        const pages = () => new Set(tree.pages.filter((page) => page.sectionId === section.id).map((page) => page.id));
        const row: Row = {
          ref,
          name: section.name,
          depth: 1,
          icon: <span className="block h-3 w-3 rounded-[3px]" style={{ background: colorValue(section.color) }} />,
          expandable: true,
          activate: () => toggle(section.id),
          add: { label: 'New page', run: () => createPage(section.id) },
          pages,
          menu: () => [
            { label: 'New Page', onSelect: () => createPage(section.id) },
            { separator: true },
            { label: 'Rename', shortcut: 'F2', onSelect: () => onRenaming(section.id) },
            colorMenu('section', section.id, section.color),
            { separator: true },
            { label: 'Import Here…', onSelect: () => actions.importFile({ sectionId: section.id }) },
            { label: 'Export…', onSelect: () => actions.exportFile(section.name, ref) },
            { separator: true },
            { label: 'Move to Trash', shortcut: 'Delete', onSelect: () => void actions.remove(ref, section.name, pages()) },
          ],
        };
        return [row, ...(collapsed.has(section.id) ? [] : pageRows(section.id, null, 2))];
      }),
    ];
  });
  const favorites = tree.pages.filter((page) => page.favorite).map((page) => pageRow(page, 0, true));

  const zoneOf = (event: DragEvent<HTMLElement>, target: NoteRef): DropZone => {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (event.clientY - rect.top) / rect.height;
    // What the row can hold drops into it; between rows it is placed.
    if (target.kind === 'page') return ratio < 0.3 ? 'before' : ratio > 0.7 ? 'after' : 'into';
    if (dragged?.kind !== target.kind) return 'into';
    return ratio < 0.5 ? 'before' : 'after';
  };

  const openMenu = (event: MouseEvent<HTMLElement>, row: Row) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.type === 'click' ? event.currentTarget.getBoundingClientRect() : null;
    setMenu({ x: rect ? rect.left : event.clientX, y: rect ? rect.bottom + 2 : event.clientY, items: row.menu() });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>, row: Row) => {
    if (event.target !== event.currentTarget) return;
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      const all = [...document.querySelectorAll<HTMLElement>('[data-note-row]')];
      all[all.indexOf(event.currentTarget) + step]?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') row.activate();
    else if (event.key === 'F2') onRenaming(row.ref.id);
    else if (event.key === 'Delete') void actions.remove(row.ref, row.ref.kind === 'page' ? pageTitle(row.name) : row.name, row.pages());
    else if (event.key === 'ArrowRight' && row.expandable) setOpen(row.ref.id, true);
    else if (event.key === 'ArrowLeft' && row.expandable) setOpen(row.ref.id, false);
    else return;
    event.preventDefault();
  };

  const smallButton = 'hidden shrink-0 rounded p-0.5 text-(--c-737d8d) hover:bg-(--c-2b303b) hover:text-white group-hover:block group-focus-within:block';

  const renderRow = (row: Row) => {
    const { id, kind } = row.ref;
    const active = kind === 'page' && id === activePageId;
    const open = !collapsed.has(id);
    const zone = !row.shortcut && drop?.id === id ? drop.zone : null;
    const label = kind === 'page' ? pageTitle(row.name) : row.name;
    return (
      <div
        key={`${row.shortcut ? 'favorite' : 'row'}-${id}`}
        role="treeitem"
        tabIndex={0}
        data-note-row
        aria-level={row.depth + 1}
        aria-label={label}
        aria-selected={active}
        aria-expanded={row.expandable ? open : undefined}
        title={label}
        draggable={!row.shortcut && renaming !== id}
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, id);
          event.dataTransfer.effectAllowed = 'move';
          setDragged(row.ref);
        }}
        onDragEnd={() => {
          setDragged(null);
          setDrop(null);
        }}
        onDragOver={(event) => {
          if (!dragged || row.shortcut) return;
          const next = zoneOf(event, row.ref);
          if (!dropMove(tree, dragged, row.ref, next)) {
            setDrop(null);
            return;
          }
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          if (drop?.id !== id || drop.zone !== next) setDrop({ id, zone: next });
        }}
        onDrop={(event) => {
          event.preventDefault();
          const move = dragged && dropMove(tree, dragged, row.ref, zoneOf(event, row.ref));
          setDragged(null);
          setDrop(null);
          if (move) actions.move(move);
        }}
        onClick={row.activate}
        onKeyDown={(event) => onKeyDown(event, row)}
        onContextMenu={(event) => openMenu(event, row)}
        style={{ paddingLeft: 8 + row.depth * 14 }}
        className={`group relative flex h-7 cursor-pointer items-center gap-1.5 pr-2 text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530) ${
          active ? 'bg-blue-500/10 text-white' : 'text-(--c-d1d5db)'
        } ${kind === 'notebook' ? 'font-medium' : ''} ${zone === 'into' ? 'bg-blue-500/20' : ''} ${dragged?.id === id && !row.shortcut ? 'opacity-50' : ''}`}
      >
        {(zone === 'before' || zone === 'after') && (
          <span aria-hidden className={`pointer-events-none absolute right-1 h-0.5 rounded bg-blue-500 ${zone === 'before' ? '-top-px' : '-bottom-px'}`} style={{ left: 8 + row.depth * 14 }} />
        )}
        <span className="flex w-3.5 shrink-0 justify-center text-(--c-737d8d)">
          {row.expandable && (
            <button
              type="button"
              tabIndex={-1}
              aria-label={open ? 'Collapse' : 'Expand'}
              onClick={(event) => {
                event.stopPropagation();
                toggle(id);
              }}
              className="hover:text-white"
            >
              {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>
          )}
        </span>
        <span className="shrink-0">{row.icon}</span>
        {renaming === id && !row.shortcut ? (
          <input
            autoFocus
            defaultValue={row.name}
            maxLength={kind === 'page' ? 500 : 200}
            aria-label="Name"
            onFocus={(event) => event.target.select()}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape') event.currentTarget.value = row.name;
              if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
            }}
            onBlur={(event) => {
              const name = event.target.value.trim();
              onRenaming(null);
              if (name && name !== row.name) actions.rename(row.ref, name);
            }}
            className="h-5 min-w-0 flex-1 rounded border border-blue-500 bg-(--c-111318) px-1 text-xs font-normal text-white outline-none"
          />
        ) : (
          <span className={`min-w-0 flex-1 truncate ${kind === 'page' && !row.name.trim() ? 'italic text-(--c-737d8d)' : ''}`}>{label}</span>
        )}
        {row.trailing}
        {row.add && (
          <button
            type="button"
            tabIndex={-1}
            title={row.add.label}
            aria-label={`${row.add.label} in ${label}`}
            onClick={(event) => {
              event.stopPropagation();
              row.add?.run();
            }}
            className={smallButton}
          >
            <Plus size={13} />
          </button>
        )}
        <button type="button" tabIndex={-1} title="More actions" aria-label={`Actions for ${label}`} onClick={(event) => openMenu(event, row)} className={smallButton}>
          <Ellipsis size={13} />
        </button>
      </div>
    );
  };

  return (
    <>
      {favorites.length > 0 && (
        <div role="tree" aria-label="Favorites" className="mb-2 border-b border-(--c-202530) pb-2">
          {favorites.map(renderRow)}
        </div>
      )}
      <div role="tree" aria-label="Notebooks">
        {rows.map(renderRow)}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}
