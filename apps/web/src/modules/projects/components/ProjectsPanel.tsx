import type { Project, ProjectEntry } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

import CollectionSections from '../../../core/components/CollectionSections';
import ContextMenu from '../../../core/components/ContextMenu';
import type { ItemCollections } from '../../../core/hooks/useItemCollections';
import { ChevronRight, Ellipsis, FolderPlus, LocateFixed, Plus, Search } from '../../../core/icons';
import { ITEM_DRAG_TYPE } from '../../../core/lib/collections';
import type { MenuEntry } from '../../../core/lib/menu';
import { hasFiles } from '../../../core/lib/textFile';
import { KINDS } from '../lib/kinds';
import { folderOf, join } from '../lib/paths';
import { keyOf, type Projects, type TreeItem } from '../useProjects';
import { FileIcon, ProjectIcon } from './ui';

/** A name that is being typed: of a new entry in the folder `path`, or of the entry `path`. */
export interface NameEdit extends TreeItem {
  mode: 'file' | 'folder' | 'rename';
}

interface ProjectsPanelProps {
  /** The run bar; null where nothing can be run. */
  runBar: ReactNode;
  catalog: Projects;
  groups: ItemCollections;
  /** The file of the active tab. */
  active: TreeItem | null;
  /** Keys of files with changes that are not saved. */
  dirty: ReadonlySet<string>;
  edit: NameEdit | null;
  onEdited: (name: string | null) => void;
  menuOf: (project: Project, path: string, folder: boolean) => MenuEntry[];
  onOpen: (item: TreeItem, keep: boolean) => void;
  onRename: (item: TreeItem) => void;
  onDelete: (item: TreeItem) => void;
  onMove: (item: TreeItem, folder: string) => void;
  onAdd: (collectionId?: string) => void;
  /** Folders dropped from outside. */
  onDropFolders: (paths: string[]) => void;
  onLocate: (() => void) | null;
  onFind: () => void;
}

const ENTRY_DRAG_TYPE = 'application/x-tiger-project-entry';
/** What is dragged: its data cannot be read before it is dropped. */
let dragged: TreeItem | null = null;

const toolClass = 'flex flex-col items-center gap-0.5 rounded-md py-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200 disabled:pointer-events-none disabled:opacity-40';
const indent = (depth: number): CSSProperties => ({ paddingLeft: 6 + depth * 12 });
/** Rows out of sight cost nothing: a folder can have thousands. */
const rowStyle = (depth: number): CSSProperties => ({ ...indent(depth), contentVisibility: 'auto', containIntrinsicHeight: 24 });

function NameInput({ initial, depth, onDone }: { initial: string; depth: number; onDone: (name: string | null) => void }) {
  const [name, setName] = useState(initial);
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(value?.trim() || null);
  };
  return (
    <div style={indent(depth)} className="flex h-6 items-center pr-2">
      <input
        autoFocus
        aria-label="Name"
        value={name}
        spellCheck={false}
        maxLength={1000}
        // The name without its extension.
        onFocus={(event) => event.target.setSelectionRange(0, initial.lastIndexOf('.') > 0 ? initial.lastIndexOf('.') : initial.length)}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') finish(name);
          if (event.key === 'Escape') finish(null);
        }}
        onBlur={() => finish(name)}
        className="ml-4 h-[22px] min-w-0 flex-1 rounded border border-blue-500 bg-(--c-171b24) px-1.5 text-xs text-(--c-e5e7eb) outline-none"
      />
    </div>
  );
}

/** The projects by collection, each with its files as a tree. */
export default function ProjectsPanel(props: ProjectsPanelProps) {
  const { catalog, groups, active, dirty, edit, onEdited, menuOf, onOpen } = props;
  const { projects, error, expanded, revealed, watch } = catalog;
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => watch(), [watch]);

  // Scrolls to the revealed file as soon as its folders are loaded.
  const shownReveal = useRef(0);
  useEffect(() => {
    if (!revealed || shownReveal.current === revealed.nonce) return;
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find((element) => element.dataset.key === keyOf(revealed));
    if (!row) return;
    shownReveal.current = revealed.nonce;
    row.scrollIntoView({ block: 'center' });
  });

  const openMenu = (event: MouseEvent, project: Project, path: string, folder: boolean) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.type === 'click' ? event.currentTarget.getBoundingClientRect() : null;
    setMenu({ x: rect?.left ?? event.clientX, y: rect ? rect.bottom + 2 : event.clientY, items: menuOf(project, path, folder) });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-row]');
    if (!row || event.ctrlKey || event.metaKey || event.altKey) return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-row]')];
    const at = rows.indexOf(row);
    const { projectId, path = '', folder } = row.dataset;
    const item = projectId ? { projectId, path } : null;
    const isOpen = item !== null && expanded.has(keyOf(item));
    const goTo = (target: HTMLElement | undefined) => target?.focus();
    if (event.key === 'ArrowDown') goTo(rows[at + 1]);
    else if (event.key === 'ArrowUp') goTo(rows[at - 1]);
    else if (!item) return;
    else if (event.key === 'ArrowRight' && folder) {
      if (isOpen) goTo(rows[at + 1]);
      else catalog.setExpanded(item, true);
    } else if (event.key === 'ArrowLeft') {
      if (folder && isOpen) catalog.setExpanded(item, false);
      else goTo(rows.find((other) => path !== '' && other.dataset.key === keyOf({ projectId: item.projectId, path: folderOf(path) })));
    } else if (event.key === 'F2') props.onRename(item);
    else if ((event.key === 'Delete' || (event.key === 'Backspace' && window.desktopAPI?.platform === 'darwin')) && path) props.onDelete(item);
    else if (event.key === 'Enter' && !folder) onOpen(item, true);
    else return;
    event.preventDefault();
  };

  /** Files of a project are dropped on a folder, or on a file to go beside it. */
  const dropProps = (projectId: string, folder: string) => {
    const key = keyOf({ projectId, path: folder });
    const accepts = (event: DragEvent) => event.dataTransfer.types.includes(ENTRY_DRAG_TYPE) && dragged?.projectId === projectId && folderOf(dragged.path) !== folder && !`${folder}/`.startsWith(`${dragged.path}/`);
    return {
      onDragOver: (event: DragEvent) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        if (dropTarget !== key) setDropTarget(key);
      },
      onDragLeave: () => setDropTarget((current) => (current === key ? null : current)),
      onDrop: (event: DragEvent) => {
        setDropTarget(null);
        if (!accepts(event) || !dragged) return;
        event.preventDefault();
        props.onMove(dragged, folder);
      },
    };
  };

  const nameInput = (initial: string, depth: number) => edit && <NameInput key={`${edit.mode}:${keyOf(edit)}`} initial={initial} depth={depth} onDone={onEdited} />;

  const entries = (project: Project, folder: string, depth: number) => {
    const loaded = catalog.folderOf({ projectId: project.id, path: folder });
    const adding = edit && edit.mode !== 'rename' && edit.projectId === project.id && edit.path === folder;
    return (
      <>
        {adding && nameInput('', depth)}
        {loaded?.entries === null && <p style={indent(depth + 1)} className="py-1 text-[11px] text-red-300">This folder cannot be read.</p>}
        {loaded?.entries?.length === 0 && !adding && depth === 1 && <p style={indent(depth + 1)} className="py-1 text-[11px] text-(--c-626b7a)">The folder is empty.</p>}
        {loaded?.entries?.map((entry) => row(project, join(folder, entry.name), entry, depth))}
        {loaded && loaded.more > 0 && <p style={indent(depth + 1)} className="py-1 text-[11px] text-(--c-626b7a)">{loaded.more} more are not shown.</p>}
      </>
    );
  };

  const row = (project: Project, path: string, { name, folder }: ProjectEntry, depth: number) => {
    const item = { projectId: project.id, path };
    const key = keyOf(item);
    const open = folder && expanded.has(key);
    const isActive = active !== null && keyOf(active) === key;
    if (edit?.mode === 'rename' && keyOf(edit) === key) return <div key={key}>{nameInput(name, depth)}</div>;
    return (
      <div key={key}>
        <button
          type="button"
          data-row
          data-key={key}
          data-project-id={project.id}
          data-path={path}
          data-folder={folder || undefined}
          aria-expanded={folder ? open : undefined}
          draggable
          onDragStart={(event) => {
            dragged = item;
            event.dataTransfer.setData(ENTRY_DRAG_TYPE, key);
            event.dataTransfer.effectAllowed = 'move';
          }}
          {...dropProps(project.id, folder ? path : folderOf(path))}
          onClick={(event) => (folder ? catalog.setExpanded(item, !open) : onOpen(item, event.detail > 1))}
          onContextMenu={(event) => openMenu(event, project, path, folder)}
          style={rowStyle(depth)}
          className={`flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530) ${isActive ? 'bg-(--c-252a34) text-white' : 'text-(--c-c4c9d2)'} ${dropTarget === key ? 'bg-blue-500/15' : ''}`}
        >
          <ChevronRight size={11} className={`shrink-0 text-(--c-626b7a) transition-transform ${folder ? (open ? 'rotate-90' : '') : 'invisible'}`} />
          {!folder && <FileIcon path={path} size={13} />}
          <span className="min-w-0 flex-1 truncate">{name}</span>
          {dirty.has(key) && <span title="Not saved" className="size-1.5 shrink-0 rounded-full bg-amber-400" />}
        </button>
        {open && entries(project, path, depth + 1)}
      </div>
    );
  };

  const projectRow = (project: Project) => {
    const item = { projectId: project.id, path: '' };
    const key = keyOf(item);
    const open = expanded.has(key) && !project.missing;
    const kind = project.kind && KINDS[project.kind].label;
    if (edit?.mode === 'rename' && keyOf(edit) === key) return <div key={key}>{nameInput(project.name, 0)}</div>;
    return (
      <div key={key}>
        <div
          draggable
          onDragStart={(event) => {
            event.dataTransfer.setData(ITEM_DRAG_TYPE, project.id);
            event.dataTransfer.effectAllowed = 'move';
          }}
          onContextMenu={(event) => openMenu(event, project, '', true)}
          {...dropProps(project.id, '')}
          className={`group flex items-center pr-2 hover:bg-(--c-202530) focus-within:bg-(--c-202530) ${dropTarget === key ? 'bg-blue-500/15' : ''}`}
        >
          <button
            type="button"
            data-row
            data-key={key}
            data-project-id={project.id}
            data-path=""
            data-folder
            aria-expanded={open}
            title={project.missing ? `${project.path}\nThe folder was not found.` : project.path}
            onClick={() => catalog.setExpanded(item, !open)}
            style={indent(0)}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 text-left text-xs outline-none"
          >
            <ChevronRight size={11} className={`shrink-0 text-(--c-626b7a) transition-transform ${open ? 'rotate-90' : ''}`} />
            <ProjectIcon kind={project.kind} />
            <span className={`truncate font-medium ${project.missing ? 'text-(--c-626b7a) line-through' : 'text-(--c-d5d8df)'}`}>{project.name}</span>
            <span className="min-w-0 flex-1 truncate text-[10px] text-(--c-626b7a)">{project.missing ? 'not found' : kind}</span>
          </button>
          <button type="button" aria-label={`Actions for ${project.name}`} onClick={(event) => openMenu(event, project, '', true)} className="shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white focus:opacity-100 group-hover:opacity-100">
            <Ellipsis size={14} />
          </button>
        </div>
        {open && entries(project, '', 1)}
      </div>
    );
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        const paths = [...event.dataTransfer.files].flatMap((file) => window.desktopAPI?.files?.pathFor(file) ?? []);
        if (paths.length > 0) props.onDropFolders(paths);
      }}
    >
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {props.runBar}
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto py-2" onKeyDown={onKeyDown}>
        {error && (
          <div className="px-4 py-3 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={() => void catalog.reload()} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">Try again</button>
          </div>
        )}
        {projects?.length === 0 && <p className="px-4 py-3 text-[11px] leading-5 text-(--c-626b7a)">Add the folder of a project, or drop it here, to see and edit its files. Group projects in collections such as Node.js or NestJS.</p>}
        {projects && (
          <CollectionSections {...groups} items={projects} collectionOf={(project) => project.collectionId} noun="project" storageKey="tiger.projects.collapsedCollections" reveal={revealed && { id: revealed.projectId, nonce: revealed.nonce }} onAdd={props.onAdd}>
            {(list) => list.map(projectRow)}
          </CollectionSections>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-4 gap-1 border-t border-(--c-292d36) p-1.5">
        {(
          [
            [Plus, 'Add project', () => props.onAdd(), 'Add the folder of a project'],
            [FolderPlus, 'Collection', groups.onNew, 'New collection'],
            [Search, 'Go to file', props.onFind, 'Find a file by its name'],
            [LocateFixed, 'Locate', props.onLocate, 'Show the open file in the tree'],
          ] as const
        ).map(([Icon, label, onClick, title]) => (
          <button key={label} type="button" title={title} disabled={!onClick} onClick={() => onClick?.()} className={toolClass}>
            <Icon size={15} />
            <span className="whitespace-nowrap text-[10px]">{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
