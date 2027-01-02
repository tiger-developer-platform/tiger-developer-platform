import type { Project } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { errorMessage } from '../../core/api/client';
import { useItemCollections } from '../../core/hooks/useItemCollections';
import { FileCode2 } from '../../core/icons';
import { isExtraWindow } from '../../core/lib/appWindow';
import { alertDialog, askToSave, confirmDialog } from '../../core/lib/dialogs';
import { stableComponent } from '../../core/lib/latestCallbacks';
import type { MenuEntry } from '../../core/lib/menu';
import { readStorage, writeStorage } from '../../core/lib/storage';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { projectsApi } from './api';
import FileQuickOpen from './components/FileQuickOpen';
import FileView from './components/FileView';
import ProjectsPanel, { type NameEdit } from './components/ProjectsPanel';
import { FileIcon } from './components/ui';
import { documents } from './lib/documents';
import { folderOf, fullPath, isWithin, join, movedPath, nameOf } from './lib/paths';
import { createFileTab, isFileTab, type ProjectFileTab } from './tabs';
import { keyOf, useProjects, type TreeItem } from './useProjects';

const FilePane = stableComponent(FileView);

const RECENT_KEY = 'tiger.projects.recentFiles';
const WRAP_KEY = 'tiger.projects.wordWrap';
const CHECK_MS = 2000;
const DRAFT_MS = 500;

const copy = (text: string) => void navigator.clipboard.writeText(text).catch(() => undefined);
const fail = (error: unknown, fallback: string) => void alertDialog(errorMessage(error, fallback));
const FILE_MANAGER = { darwin: 'Finder', win32: 'File Explorer' }[window.desktopAPI?.platform ?? ''] ?? 'the File Manager';

export function useProjectsWorkbench(shell: ShellApi<ProjectFileTab>): ModuleWorkbench<ProjectFileTab> {
  const store = shell.tabs;
  const catalog = useProjects();
  const { projects, reload } = catalog;
  const groups = useItemCollections({ scope: 'projects', noun: 'projects', items: projects ?? [], move: projectsApi.move, reload });
  const summary = useSyncExternalStore(documents.subscribe, documents.getSummary);
  const [edit, setEdit] = useState<NameEdit | null>(null);
  const [recent, setRecent] = useState(() => readStorage<string[]>(RECENT_KEY, []));
  const [wrap, setWrap] = useState(() => readStorage<boolean>(WRAP_KEY, false));

  const fileTabs = store.tabs.filter(isFileTab);
  const activeTab = fileTabs.find((tab) => tab.id === store.activeTabId) ?? null;
  const isDirty = (tab: ProjectFileTab) => summary[tab.id]?.dirty ?? tab.draft !== undefined;
  const dirtyTabs = fileTabs.filter(isDirty);
  const projectOf = (id: string) => projects?.find((project) => project.id === id);

  useEffect(() => {
    writeStorage(WRAP_KEY, wrap);
    documents.setWrap(wrap);
  }, [wrap]);

  // Changes are kept with the tab, so that they are there after a restart.
  const { tabsRef, updateTab } = store;
  useEffect(() => {
    const timers = new Map<string, number>();
    documents.setEditListener((id) => {
      const tab = tabsRef.current.find((item) => item.id === id);
      window.clearTimeout(timers.get(id));
      timers.set(id, window.setTimeout(() => updateTab<ProjectFileTab>(id, { draft: documents.draftOf(id), ...(documents.statusOf(id).dirty && { preview: undefined }) }), tab?.preview ? 0 : DRAFT_MS));
    });
  }, [tabsRef, updateTab]);

  const tabIds = fileTabs.map((tab) => tab.id).join(' ');
  useEffect(() => documents.keep(new Set(tabIds.split(' '))), [tabIds]);

  useEffect(() => {
    if (!tabIds) return;
    const check = () => {
      if (document.visibilityState === 'visible') void documents.check().catch(() => undefined);
    };
    const timer = window.setInterval(check, CHECK_MS);
    window.addEventListener('focus', check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
    };
  }, [tabIds]);

  // Other changes are kept; only very large ones would be lost.
  useEffect(() => {
    if (isExtraWindow) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!tabsRef.current.some((tab) => documents.hasUnstoredChanges(tab.id))) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [tabsRef]);

  const openFile = (item: TreeItem, { keep = true, focus = true, line = null }: { keep?: boolean; focus?: boolean; line?: number | null } = {}) => {
    const key = keyOf(item);
    setRecent((previous) => {
      const next = [key, ...previous.filter((other) => other !== key)].slice(0, 50);
      writeStorage(RECENT_KEY, next);
      return next;
    });
    const tabs = tabsRef.current.filter(isFileTab);
    let tab = tabs.find((other) => keyOf(other) === key);
    const replaced = keep || tab ? undefined : tabs.find((other) => other.preview && !other.pinned && !documents.statusOf(other.id).dirty);
    if (tab) {
      if (keep && tab.preview) updateTab<ProjectFileTab>(tab.id, { preview: undefined });
      store.setActiveTabId(tab.id);
    } else if (replaced) {
      tab = replaced;
      documents.close(tab.id);
      updateTab<ProjectFileTab>(tab.id, { ...item, draft: undefined });
      store.setActiveTabId(tab.id);
    } else {
      tab = createFileTab(item.projectId, item.path, !keep);
      store.addTab(tab);
    }
    if (focus || line !== null) documents.reveal(tab.id, line);
  };

  const save = async (tab: ProjectFileTab, overwrite = false): Promise<boolean> => {
    try {
      return await documents.save(tab.id, overwrite);
    } catch (error) {
      await alertDialog(errorMessage(error, 'The file could not be saved.'));
      return false;
    }
  };
  const saveAll = async () => {
    for (const tab of dirtyTabs) await save(tab);
  };

  const closeTabs = async (tabs: ProjectFileTab[]) => {
    for (const tab of tabs) {
      store.closeTab(tab.id);
      // The next one is closed with the tabs that are left.
      await new Promise((resolve) => setTimeout(resolve));
    }
  };

  const add = async (folder: string, collectionId?: string) => {
    try {
      const project = await projectsApi.add({ path: folder, collectionId });
      await reload();
      catalog.reveal({ projectId: project.id, path: '' });
    } catch (error) {
      fail(error, 'The project could not be added.');
    }
  };
  const chooseAndAdd = async (collectionId?: string) => {
    const select = window.desktopAPI?.selectFile;
    const folder = select ? await select('folder') : window.prompt('Full path of the folder');
    if (folder) await add(folder, collectionId);
  };

  const startNew = (projectId: string, folder: string, mode: 'file' | 'folder') => {
    shell.revealSidebar('projects');
    catalog.reveal({ projectId, path: folder });
    catalog.setExpanded({ projectId, path: folder }, true);
    setEdit({ projectId, path: folder, mode });
  };

  /** Moves or renames a file or folder, with the tabs of what is in it. */
  const moveEntry = async ({ projectId, path }: TreeItem, to: string) => {
    if (to === path) return;
    try {
      await projectsApi.moveEntry(projectId, path, to);
      for (const tab of tabsRef.current.filter(isFileTab)) {
        if (tab.projectId !== projectId || !isWithin(tab.path, path)) continue;
        const moved = movedPath(tab.path, path, to);
        documents.renamed(tab.id, moved);
        updateTab<ProjectFileTab>(tab.id, { path: moved });
      }
      for (const key of catalog.expanded) {
        const expandedPath = key.startsWith(`${projectId}/`) ? key.slice(projectId.length + 1) : null;
        if (expandedPath !== null && isWithin(expandedPath, path)) catalog.setExpanded({ projectId, path: movedPath(expandedPath, path, to) }, true);
      }
    } catch (error) {
      fail(error, 'It could not be moved.');
    }
    await catalog.refresh(projectId);
  };

  const finishEdit = async (name: string | null) => {
    const change = edit;
    setEdit(null);
    if (!change || !name) return;
    const { projectId, path, mode } = change;
    if (mode === 'rename') {
      if (path) await moveEntry(change, join(folderOf(path), name));
      else {
        await projectsApi.rename(projectId, name).catch((error: unknown) => fail(error, 'The project could not be renamed.'));
        await reload();
      }
      return;
    }
    // "routes/users.ts" creates the folder too.
    const created = join(path, name.replaceAll('\\', '/').replace(/^\/+|\/+$/g, ''));
    try {
      await projectsApi.create(projectId, created, mode === 'folder');
      catalog.reveal({ projectId, path: created });
      if (mode === 'file') openFile({ projectId, path: created });
    } catch (error) {
      fail(error, 'It could not be created.');
    }
  };

  const remove = async ({ projectId, path }: TreeItem) => {
    const project = projectOf(projectId);
    if (!project || !path) return;
    const inside = () => tabsRef.current.filter(isFileTab).filter((tab) => tab.projectId === projectId && isWithin(tab.path, path));
    const unsaved = inside().some((tab) => documents.statusOf(tab.id).dirty || tab.draft) ? '\n\nIt has changes that are not saved.' : '';
    const trash = window.desktopAPI?.files?.trash;
    if (trash && !(await confirmDialog({ title: 'Delete', message: `Move "${nameOf(path)}" to the trash?${unsaved}`, confirmLabel: 'Move to Trash', danger: true }))) return;
    const moved = trash ? await trash(fullPath(project, path)).then(() => true, () => false) : false;
    try {
      if (!moved) {
        const why = trash ? 'It could not be moved to the trash.\n\n' : '';
        if (!(await confirmDialog({ title: 'Delete', message: `Delete "${nameOf(path)}" permanently?\n\n${why}This cannot be undone.${trash ? '' : unsaved}`, confirmLabel: 'Delete Permanently', danger: true }))) return;
        await projectsApi.deleteEntry(projectId, path);
      }
      await closeTabs(inside());
    } catch (error) {
      fail(error, 'It could not be deleted.');
    }
    await catalog.refresh(projectId);
  };

  const moveInto = async (item: TreeItem, folder: string) => {
    const project = projectOf(item.projectId);
    if (await confirmDialog({ title: 'Move', message: `Move "${nameOf(item.path)}" to "${folder || project?.name}"?`, confirmLabel: 'Move' })) await moveEntry(item, join(folder, nameOf(item.path)));
  };

  const removeProject = async (project: Project) => {
    const tabs = () => tabsRef.current.filter(isFileTab).filter((tab) => tab.projectId === project.id);
    const unsaved = tabs().filter((tab) => documents.statusOf(tab.id).dirty || tab.draft).length;
    const lost = unsaved ? `\n\nChanges in ${unsaved} open ${unsaved === 1 ? 'file' : 'files'} are not saved and will be lost.` : '';
    if (!(await confirmDialog({ title: 'Remove Project', message: `Remove "${project.name}" from the list?\n\nThe folder ${project.path} stays as it is.${lost}`, confirmLabel: 'Remove', danger: unsaved > 0 }))) return;
    try {
      await projectsApi.remove(project.id);
      await closeTabs(tabs());
    } catch (error) {
      fail(error, 'The project could not be removed.');
    }
    await reload();
  };

  const placeEntries = (project: Project, path: string, folder: boolean): MenuEntry[] => {
    const reveal = window.desktopAPI?.files?.reveal;
    return [
      ...(shell.openTerminal ? [{ label: 'Open in Terminal', onSelect: () => shell.openTerminal?.(fullPath(project, folder ? path : folderOf(path))) }] : []),
      ...(reveal ? [{ label: `Show in ${FILE_MANAGER}`, onSelect: () => void reveal(fullPath(project, path)) }] : []),
      { label: 'Copy Path', onSelect: () => copy(fullPath(project, path)) },
      ...(path ? [{ label: 'Copy Relative Path', onSelect: () => copy(path) }] : []),
    ];
  };
  const menuOf = (project: Project, path: string, folder: boolean): MenuEntry[] => {
    const item = { projectId: project.id, path };
    const parent = folder ? path : folderOf(path);
    const missing = project.missing;
    const create: MenuEntry[] = [
      { label: 'New File…', disabled: missing, onSelect: () => startNew(project.id, parent, 'file') },
      { label: 'New Folder…', disabled: missing, onSelect: () => startNew(project.id, parent, 'folder') },
      { separator: true },
    ];
    if (path) {
      return [
        ...(folder ? [] : [{ label: 'Open', onSelect: () => openFile(item) }, { separator: true } as const]),
        ...create,
        ...placeEntries(project, path, folder),
        { separator: true },
        { label: 'Rename…', shortcut: 'F2', onSelect: () => setEdit({ ...item, mode: 'rename' }) },
        { label: 'Delete…', onSelect: () => void remove(item) },
      ];
    }
    return [
      ...create,
      ...(missing ? [] : [...placeEntries(project, '', true), { separator: true } as const]),
      { label: 'Collapse Folders', onSelect: () => catalog.collapseAll(project.id) },
      { separator: true },
      { label: 'Rename…', shortcut: 'F2', onSelect: () => setEdit({ ...item, mode: 'rename' }) },
      groups.moveEntry(project),
      { label: 'Remove from List…', onSelect: () => void removeProject(project) },
    ];
  };

  const locate = (item: TreeItem) => {
    shell.revealSidebar('projects');
    catalog.reveal({ projectId: item.projectId, path: item.path });
  };
  const findFile = () => shell.setQuickOpen({ query: '', moduleId: 'projects' });

  /** Files of the same name are told apart by their folder. */
  const labelOf = (tab: ProjectFileTab) => {
    const name = nameOf(tab.path);
    const same = fileTabs.some((other) => other.id !== tab.id && nameOf(other.path) === name);
    return same ? `${name} · ${nameOf(folderOf(tab.path)) || projectOf(tab.projectId)?.name || ''}` : name;
  };
  const lastProject = useRef<string | null>(null);
  useEffect(() => {
    if (activeTab) lastProject.current = activeTab.projectId;
  });

  return {
    owns: isFileTab,
    presentTab: (tab) => {
      const project = projectOf(tab.projectId);
      return {
        label: labelOf(tab),
        tooltip: project ? fullPath(project, tab.path) : tab.path,
        icon: <FileIcon path={tab.path} />,
        preview: tab.preview,
        markers: isDirty(tab) ? <span title="Not saved" className="size-1.5 shrink-0 rounded-full bg-amber-400" /> : undefined,
      };
    },
    renderTab: (tab) => <FilePane tab={tab} projectName={projectOf(tab.projectId)?.name ?? 'Project'} visible={shell.visibleTabIds.has(tab.id)} onSave={(overwrite) => void save(tab, overwrite)} onLocate={() => locate(tab)} />,
    tabMenu: (tab) => {
      const project = projectOf(tab.projectId);
      return [
        ...(tab.preview ? [{ label: 'Keep Open', onSelect: () => updateTab<ProjectFileTab>(tab.id, { preview: undefined }) }] : []),
        { label: 'Show in the Tree', onSelect: () => locate(tab) },
        ...(project ? placeEntries(project, tab.path, false) : []),
        { separator: true },
      ];
    },
    canCloseTab: async (tab) => {
      if (!documents.statusOf(tab.id).dirty && !(tab.draft && documents.statusOf(tab.id).state === 'loading')) return true;
      const answer = await askToSave(`Save the changes to "${nameOf(tab.path)}"?`, 'Close File');
      if (answer === 'cancel') return false;
      if (answer === 'discard') return true;
      // A tab that was not shown since the start has not been read yet.
      if (documents.statusOf(tab.id).state === 'loading') {
        store.setActiveTabId(tab.id);
        return false;
      }
      if (await save(tab)) return true;
      store.setActiveTabId(tab.id);
      return false;
    },
    newTab: (beside, split) => {
      // There is no empty file: the same one to the side, or the palette to choose one.
      if (beside && split) {
        const tab = createFileTab(beside.projectId, beside.path, false);
        return store.addTab(tab, { after: beside.id });
      }
      findFile();
      return null;
    },
    menus: {
      file: [
        { label: 'Add Project…', onSelect: () => void chooseAndAdd() },
        { label: 'New Project Collection…', onSelect: groups.onNew },
        { label: 'Go to File…', onSelect: findFile },
        { separator: true },
        { label: 'Save File', shortcut: shell.key('saveQuery'), disabled: !activeTab || (!isDirty(activeTab) && summary[activeTab.id]?.disk !== 'deleted'), onSelect: () => void (activeTab && save(activeTab)) },
        { label: 'Save All Files', disabled: dirtyTabs.length === 0, onSelect: () => void saveAll() },
      ],
      viewTools: [{ label: 'Word Wrap in Files', checked: wrap, onSelect: () => setWrap((on) => !on) }],
    },
    sidebar: {
      label: 'Projects',
      icon: <FileCode2 size={19} />,
      content: (
        <ProjectsPanel
          catalog={catalog}
          groups={groups}
          active={activeTab}
          dirty={new Set(dirtyTabs.map(keyOf))}
          edit={edit}
          onEdited={(name) => void finishEdit(name)}
          menuOf={menuOf}
          onOpen={(item, keep) => openFile(item, { keep, focus: keep })}
          onRename={(item) => setEdit({ ...item, mode: 'rename' })}
          onDelete={(item) => void remove(item)}
          onMove={(item, folder) => void moveInto(item, folder)}
          onAdd={(collectionId) => void chooseAndAdd(collectionId)}
          onDropFolders={(paths) => void (async () => {
            for (const path of paths) await add(path);
          })()}
          onLocate={activeTab && (() => locate(activeTab))}
          onFind={findFile}
        />
      ),
    },
    overlays: groups.dialog,
    searchPlaceholder: 'Go to file',
    renderQuickOpen: (_state, _commands, close) => (
      <FileQuickOpen
        projects={projects ?? []}
        projectId={activeTab?.projectId ?? lastProject.current}
        recent={recent}
        onOpen={(file, line) => {
          close();
          openFile(file, { line });
        }}
        onCommands={(query) => shell.setQuickOpen({ query })}
        onClose={close}
      />
    ),
  };
}
