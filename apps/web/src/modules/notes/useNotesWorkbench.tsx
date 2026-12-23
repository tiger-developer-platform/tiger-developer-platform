import type { AiChatAttachment, NoteColor, NotePage, NotesTree } from '@tiger-developer-platform/contracts';
import { newId } from '@tiger-developer-platform/http-engine/request';
import { useCallback, useEffect, useState } from 'react';

import { attachToChat, useChatLink } from '../../core/ai/chatLink';
import { errorMessage } from '../../core/api/client';
import { FileText, NotebookText } from '../../core/icons';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import type { MenuEntry } from '../../core/lib/menu';
import { readStorage, writeStorage } from '../../core/lib/storage';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { notesApi } from './api';
import { colorValue, nextColor } from './colors';
import LazyNotePage from './components/LazyNotePage';
import NotesPanel, { type NotesActions } from './components/NotesPanel';
import { announce, changePage, flushPages, saverOf, trackCreation, watchWindows } from './lib/openPages';
import { fromMarkdown } from './lib/fromMarkdown';
import { toMarkdown, type DocNode } from './lib/markdown';
import { importSummary } from './lib/importSummary';
import { checkSize, exportNotes, pickNotesFile } from './lib/notesFile';
import { pageLocation, pageTitle, UNTITLED } from './lib/tree';
import { createNoteTab, isNoteTab, type NotePageTab } from './tabs';

/** Page the tasks of the task list go to. */
const TASKS_PAGE = 'Tasks';

/** Longest text of a page in the AI chat. */
const CHAT_LIMIT = 150_000;

/** Section new pages go to when no page is open. */
const SECTION_KEY = 'tiger.notes.section';

/** The notebooks, sections and pages, loaded from the service and kept up to date. */
function useNotesTree() {
  const [tree, setTree] = useState<NotesTree | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      notesApi.tree().then(
        (loaded) => {
          setTree(loaded);
          setError(null);
        },
        (failure: unknown) => setError(errorMessage(failure, 'Notes could not be loaded.')),
      ),
    [],
  );
  useEffect(() => {
    void reload();
    return watchWindows(() => void reload());
  }, [reload]);

  const patchPage = useCallback((page: NotePage) => {
    setTree((current) => current && { ...current, pages: current.pages.map((item) => (item.id === page.id ? page : item)) });
  }, []);

  return { tree, error, reload, patchPage };
}

export function useNotesWorkbench(shell: ShellApi<NotePageTab>): ModuleWorkbench<NotePageTab> {
  const store = shell.tabs;
  const { tree, error, reload, patchPage } = useNotesTree();
  const activeTab = store.tabs.find((tab): tab is NotePageTab => tab.id === store.activeTabId && isNoteTab(tab)) ?? null;

  /** Loads the changed tree here and in the other windows. */
  const changed = async () => {
    announce({ type: 'tree' });
    await reload();
  };
  /** Runs a change and reloads; false (after a message) when it failed. */
  const attempt = async (change: () => Promise<unknown>, failed: string): Promise<boolean> => {
    try {
      await change();
      return true;
    } catch (failure) {
      void alertDialog(errorMessage(failure, failed));
      return false;
    } finally {
      await changed();
    }
  };

  const open = (pageId: string, title: string) => {
    const existing = store.tabsRef.current.find((tab) => isNoteTab(tab) && tab.pageId === pageId);
    if (existing) store.setActiveTabId(existing.id);
    else store.addTab(createNoteTab(pageId, title));
  };

  /** The section of a new page: the open page's, the last one used, or the first (made when there is none). */
  const targetSection = async (): Promise<string> => {
    const current = tree ?? (await notesApi.tree());
    const known = [activeTab && pageLocation(current, activeTab.pageId).section?.id, readStorage<string | null>(SECTION_KEY, null)].find((id) =>
      current.sections.some((section) => section.id === id),
    );
    if (known) return known;
    if (current.sections[0]) return current.sections[0].id;
    const notebook = current.notebooks[0] ?? (await notesApi.createNotebook('My Notebook', 'blue'));
    return (await notesApi.createSection(notebook.id, 'Quick Notes', 'orange')).id;
  };

  /** Opens a tab on a new page at once; the page is created meanwhile. Returns the tab's id. */
  const createPage = (at: { sectionId?: string; parentId?: string } = {}, after?: string): string => {
    const pageId = newId();
    trackCreation(
      pageId,
      (async () => {
        const sectionId = at.sectionId ?? (await targetSection());
        await notesApi.createPage({ id: pageId, sectionId, parentId: at.parentId ?? null });
        writeStorage(SECTION_KEY, sectionId);
        await changed();
      })(),
    );
    const tab = createNoteTab(pageId, '');
    store.addTab(tab, { after });
    return tab.id;
  };

  const actions: NotesActions = {
    open: (page) => open(page.id, page.title),
    openId: open,
    createPage: (sectionId, parentId) => void createPage({ sectionId, parentId }),
    createNotebook: async () => {
      let id: string | null = null;
      await attempt(async () => {
        const notebook = await notesApi.createNotebook('New Notebook', nextColor(tree?.notebooks.length ?? 0));
        await notesApi.createSection(notebook.id, 'New Section', nextColor((tree?.sections.length ?? 0) + 1));
        id = notebook.id;
      }, 'The notebook could not be created.');
      return id;
    },
    createSection: async (notebookId) => {
      let id: string | null = null;
      await attempt(async () => {
        const count = tree?.sections.filter((section) => section.notebookId === notebookId).length ?? 0;
        id = (await notesApi.createSection(notebookId, 'New Section', nextColor(count + 1))).id;
      }, 'The section could not be created.');
      return id;
    },
    rename: (ref, name) =>
      void attempt(() => (ref.kind === 'page' ? notesApi.savePage(ref.id, { title: name }) : notesApi.updateGroup(ref.kind, ref.id, { name })), 'The name could not be changed.'),
    setColor: (kind, id, color: NoteColor) => void attempt(() => notesApi.updateGroup(kind, id, { color }), 'The color could not be changed.'),
    setFavorite: (page, favorite) => void attempt(() => notesApi.savePage(page.id, { favorite }), 'The page could not be changed.'),
    duplicate: (page) =>
      void attempt(async () => {
        await saverOf(page.id)?.flush();
        const copy = await notesApi.duplicatePage(page.id);
        open(copy.id, copy.title);
      }, 'The page could not be copied.'),
    move: (move) => void attempt(() => notesApi.move(move), 'The item could not be moved.'),
    addTask: (text) =>
      attempt(async () => {
        const { pages } = await notesApi.tree();
        const page = pages.find((item) => item.title === TASKS_PAGE) ?? (await notesApi.createPage({ sectionId: await targetSection(), title: TASKS_PAGE }));
        await changePage(page.id, () => notesApi.addTask(page.id, text));
      }, 'The task could not be added.'),
    checkTask: (task, checked) => attempt(() => changePage(task.pageId, () => notesApi.checkTask(task, checked)), 'The task could not be changed.'),
    remove: async (ref, name, pages) => {
      if (ref.kind !== 'page' && pages.size > 0) {
        const count = pages.size === 1 ? 'its page' : `its ${pages.size} pages`;
        if (!(await confirmDialog({ message: `Move "${name}" and ${count} to the trash?`, confirmLabel: 'Move to trash', danger: true }))) return;
      }
      await flushPages();
      const removed = await attempt(() => notesApi.trash(ref.kind, ref.id), 'The item could not be deleted.');
      if (!removed) return;
      for (const tab of store.tabsRef.current) if (isNoteTab(tab) && pages.has(tab.pageId)) store.closeTab(tab.id);
    },
    exportFile: (name, item) => void exportNotes(name, item).catch((failure: unknown) => alertDialog(errorMessage(failure, 'The notes could not be exported.'))),
    importFile: async (target) => {
      // Sections and pages go where the open page is, unless a place was chosen.
      const sectionId = activeTab ? pageLocation(tree, activeTab.pageId).section?.id : undefined;
      const file = await pickNotesFile();
      await attempt(async () => {
        checkSize(file);
        const result = await notesApi.importFile(file, target ?? (sectionId ? { sectionId } : {}));
        if (result.firstPageId) open(result.firstPageId, (await notesApi.page(result.firstPageId)).title);
        void alertDialog(importSummary(result));
      }, 'The notes could not be imported.');
    },
    trashChanged: () => void changed(),
    reload: () => void reload(),
  };

  /** The text of a page for the AI chat; images are left out. */
  const chatAttachment = async (pageId: string): Promise<AiChatAttachment> => {
    if (!((await saverOf(pageId)?.flush()) ?? true)) throw new Error('The page has changes that could not be saved.');
    const page = await notesApi.page(pageId);
    const title = pageTitle(page.title);
    const text = toMarkdown(title, page.content as DocNode, () => '').replace(/!\[(.*?)\]\(\)/g, '(image: $1)');
    return { kind: 'note', title, text: text.length > CHAT_LIMIT ? `${text.slice(0, CHAT_LIMIT)}\n(cut: ${text.length - CHAT_LIMIT} more characters)` : text };
  };
  useChatLink({
    sources: () =>
      store.tabsRef.current.filter(isNoteTab).map((tab) => ({ group: 'Note', label: pageTitle(pageLocation(tree, tab.pageId).page?.title ?? tab.title), load: () => chatAttachment(tab.pageId) })),
    saveNote: async (title, markdown) => {
      const sectionId = await targetSection();
      const page = await notesApi.createPage({ sectionId, title });
      try {
        await notesApi.savePage(page.id, { content: { ...fromMarkdown(markdown) } });
      } finally {
        await changed();
      }
      open(page.id, page.title);
    },
  });

  const activePage = activeTab ? pageLocation(tree, activeTab.pageId).page : null;
  const fileMenu: MenuEntry[] = [
    { label: 'New Page', onSelect: () => void createPage() },
    ...(activePage ? [{ label: 'New Subpage', onSelect: () => void createPage({ sectionId: activePage.sectionId, parentId: activePage.id }) }] : []),
    { label: 'New Notebook', onSelect: () => void actions.createNotebook() },
    { label: 'Import Notes…', onSelect: () => actions.importFile() },
    { label: 'Export All Notes…', disabled: !tree?.notebooks.length, onSelect: () => actions.exportFile('Notes') },
    // Pages save themselves; the shortcut saves at once.
    ...(activeTab ? [{ label: 'Save Page', shortcut: shell.key('saveQuery'), onSelect: () => void saverOf(activeTab.pageId)?.flush() }] : []),
  ];

  return {
    owns: isNoteTab,
    presentTab: (tab) => {
      const { page, section, notebook } = pageLocation(tree, tab.pageId);
      const title = pageTitle(page?.title ?? tab.title);
      return {
        label: title,
        title,
        tooltip: notebook && section ? `${notebook.name} › ${section.name} › ${title}` : title,
        icon: <FileText size={13} style={{ color: colorValue(section?.color ?? 'gray') }} />,
        renamable: true,
      };
    },
    renderTab: (tab) => (
      <LazyNotePage
        key={tab.pageId}
        pageId={tab.pageId}
        tree={tree}
        onSaved={(page) => {
          patchPage(page);
          if (page.title !== tab.title) store.updateTab<NotePageTab>(tab.id, { title: page.title });
        }}
        onFavorite={(page) => actions.setFavorite(page, !page.favorite)}
      />
    ),
    tabMenu: (tab) => {
      const page = pageLocation(tree, tab.pageId).page;
      return page
        ? [
            { label: page.favorite ? 'Remove from Favorites' : 'Add to Favorites', onSelect: () => actions.setFavorite(page, !page.favorite) },
            { label: 'Duplicate Page', onSelect: () => actions.duplicate(page) },
            {
              label: 'Add to AI Chat',
              onSelect: () =>
                void chatAttachment(page.id).then(
                  (attachment) => attachToChat(attachment),
                  (failure: unknown) => alertDialog(errorMessage(failure, 'The page could not be attached.')),
                ),
            },
            { separator: true },
          ]
        : [];
    },
    canCloseTab: async (tab) => {
      const saver = saverOf(tab.pageId);
      if (!saver || (await saver.flush())) return true;
      return confirmDialog({
        message: `"${pageTitle(tab.title)}" could not be saved. Close it and lose the latest changes?`,
        confirmLabel: 'Close without saving',
        danger: true,
      });
    },
    renameTab: (tab, title) => actions.rename({ kind: 'page', id: tab.pageId }, title === UNTITLED ? '' : title),
    newTab: (beside) => createPage(beside ? { sectionId: pageLocation(tree, beside.pageId).section?.id } : {}, beside?.id),
    menus: { file: fileMenu },
    sidebar: {
      label: 'Notes',
      icon: <NotebookText size={19} />,
      content: <NotesPanel tree={tree} error={error} activePageId={activeTab?.pageId ?? null} actions={actions} onNewPage={() => void createPage()} />,
    },
    searchPlaceholder: 'Search notes',
  };
}
