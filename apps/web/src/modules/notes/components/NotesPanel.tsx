import type { NoteColor, NoteItemKind, NotePage, NoteSearchResult, NotesImportTarget, NotesTree, NoteTask } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import ContextMenu from '../../../core/components/ContextMenu';
import { Ellipsis, FilePlus2, FileText, FolderPlus, ListTodo, Loader2, NotebookText, Plus, Search, Trash2, X } from '../../../core/icons';
import { notesApi } from '../api';
import { pageTitle, type NoteMove, type NoteRef } from '../lib/tree';
import NotesTreeView from './NotesTreeView';
import TasksList from './TasksList';
import TrashList from './TrashList';

export interface NotesActions {
  open: (page: NotePage) => void;
  openId: (pageId: string, title: string) => void;
  createPage: (sectionId: string, parentId?: string) => void;
  /** Creates the item and returns its id, to name it. */
  createNotebook: () => Promise<string | null>;
  createSection: (notebookId: string) => Promise<string | null>;
  rename: (ref: NoteRef, name: string) => void;
  setColor: (kind: 'notebook' | 'section', id: string, color: NoteColor) => void;
  setFavorite: (page: NotePage, favorite: boolean) => void;
  duplicate: (page: NotePage) => void;
  move: (move: NoteMove) => void;
  /** Adds a task to the "Tasks" page, which is created when there is none; false when it failed. */
  addTask: (text: string) => Promise<boolean>;
  checkTask: (task: NoteTask, checked: boolean) => Promise<boolean>;
  /** Moves the item to the trash; `pages`: the pages that go with it. */
  remove: (ref: { kind: NoteItemKind; id: string }, name: string, pages: Set<string>) => Promise<void>;
  /** Saves the item (everything without one) as a notes file. */
  exportFile: (name: string, item?: { kind: NoteItemKind; id: string }) => void;
  /** Adds the notes of a file the user chooses. */
  importFile: (target?: NotesImportTarget) => void;
  /** Something was restored or removed for good. */
  trashChanged: () => void;
  reload: () => void;
}

interface NotesPanelProps {
  tree: NotesTree | null;
  error: string | null;
  activePageId: string | null;
  actions: NotesActions;
  onNewPage: () => void;
}

type View = 'pages' | 'tasks' | 'trash';
const VIEWS = [
  { id: 'pages', label: 'Pages', Icon: NotebookText },
  { id: 'tasks', label: 'Tasks', Icon: ListTodo },
  { id: 'trash', label: 'Trash', Icon: Trash2 },
] as const;

const SEARCH_DELAY_MS = 200;

/** Pages with the searched words, from the service (it searches their text too). */
function SearchResults({ query, tree, activePageId, onOpen }: { query: string; tree: NotesTree | null; activePageId: string | null; onOpen: (id: string, title: string) => void }) {
  const [found, setFound] = useState<{ query: string; results: NoteSearchResult[]; error: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      notesApi.search(query).then(
        (results) => live && setFound({ query, results, error: null }),
        (failure: unknown) => live && setFound({ query, results: [], error: errorMessage(failure, 'The search failed.') }),
      );
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // Pages saved meanwhile are searched again.
  }, [query, tree]);

  if (!found) return <Loader2 size={14} className="mx-auto mt-6 animate-spin text-(--c-626b7a)" />;
  if (found.error) return <p className="px-4 py-6 text-center text-xs text-red-300">{found.error}</p>;
  if (!found.results.length) return <p className="px-4 py-6 text-center text-xs text-(--c-626b7a)">No page matches.</p>;
  return (
    <ul aria-label="Search results">
      {found.results.map((result) => (
        <li key={result.pageId}>
          <button
            type="button"
            onClick={() => onOpen(result.pageId, result.title)}
            className={`flex w-full items-start gap-2 px-3 py-1.5 text-left text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530) ${result.pageId === activePageId ? 'bg-blue-500/10' : ''}`}
          >
            <FileText size={13} className="mt-0.5 shrink-0 text-(--c-737d8d)" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-(--c-d1d5db)">{pageTitle(result.title)}</span>
              {result.snippet && <span className="line-clamp-2 text-[10.5px] leading-snug text-(--c-737d8d)">{result.snippet}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Sidebar: the notebooks, open tasks, the trash, and search. */
export default function NotesPanel({ tree, error, activePageId, actions, onNewPage }: NotesPanelProps) {
  const [view, setView] = useState<View>('pages');
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const query = search.trim();
  const openTasks = tree?.pages.reduce((sum, page) => sum + page.openTasks, 0) ?? 0;

  const createNotebook = async () => {
    setView('pages');
    setSearch('');
    const id = await actions.createNotebook();
    if (id) setRenaming(id);
  };
  const headerButton = 'shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-(--c-292e39)';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-(--c-2b303b) bg-(--c-111318) px-2">
          <Search size={13} className="shrink-0 text-(--c-626b7a)" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearch('');
            }}
            placeholder="Search notes"
            aria-label="Search notes"
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-(--c-626b7a) hover:text-white">
              <X size={12} />
            </button>
          )}
        </div>
        <button type="button" onClick={onNewPage} title="New page" aria-label="New page" className={headerButton}>
          <FilePlus2 size={15} />
        </button>
        <button type="button" onClick={() => void createNotebook()} title="New notebook" aria-label="New notebook" className={headerButton}>
          <FolderPlus size={15} />
        </button>
        <button
          type="button"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom + 4 });
          }}
          title="Import and export"
          aria-label="Import and export"
          className={headerButton}
        >
          <Ellipsis size={15} />
        </button>
      </div>

      {!query && (
        <div role="tablist" aria-label="Notes" className="mx-3 mb-2 flex shrink-0 gap-0.5 rounded-md bg-(--c-111318) p-0.5">
          {VIEWS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded py-1 text-[11px] ${view === id ? 'bg-(--c-252a34) text-white' : 'text-(--c-737d8d) hover:text-(--c-d5d8df)'}`}
            >
              <Icon size={12} />
              {label}
              {id === 'tasks' && openTasks > 0 && <span className="rounded-full bg-blue-500/20 px-1.5 text-[10px] text-blue-300">{openTasks}</span>}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {error && (
          <div className="px-4 py-6 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={actions.reload} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">
              Try again
            </button>
          </div>
        )}
        {query ? (
          <SearchResults query={query} tree={tree} activePageId={activePageId} onOpen={actions.openId} />
        ) : view === 'tasks' ? (
          <TasksList tree={tree} actions={actions} />
        ) : view === 'trash' ? (
          <TrashList tree={tree} onChanged={actions.trashChanged} />
        ) : tree && tree.notebooks.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">
            Keep notes next to your work: notebooks with sections of pages, with task lists, tables, code and images. Pages save themselves.
            <button
              type="button"
              onClick={onNewPage}
              className="mx-auto mt-3 flex items-center gap-1 rounded-md border border-(--c-343a46) px-2.5 py-1 text-(--c-d1d5db) hover:bg-(--c-252a34)"
            >
              <Plus size={12} />
              Write the first page
            </button>
            <button type="button" onClick={() => actions.importFile()} className="mt-2 text-(--c-9ca3af) underline hover:text-white">
              Import a notes file
            </button>
          </div>
        ) : (
          tree && <NotesTreeView tree={tree} activePageId={activePageId} renaming={renaming} onRenaming={setRenaming} actions={actions} />
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            { label: 'Import Notes…', onSelect: () => actions.importFile() },
            { label: 'Export All Notes…', disabled: !tree?.notebooks.length, onSelect: () => actions.exportFile('Notes') },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
