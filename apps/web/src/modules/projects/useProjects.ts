import type { Project, ProjectFolder } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { readStorage, writeStorage } from '../../core/lib/storage';
import { projectsApi } from './api';
import { foldersTo } from './lib/paths';

const EXPANDED_KEY = 'tiger.projects.expanded';
const REFRESH_MS = 3000;

/** A file or folder in the tree; the project itself has the path "". */
export interface TreeItem {
  projectId: string;
  path: string;
}

export const keyOf = ({ projectId, path }: TreeItem) => `${projectId}/${path}`;

export interface Projects {
  projects: Project[] | null;
  error: string | null;
  reload: () => Promise<void>;
  expanded: ReadonlySet<string>;
  folderOf: (item: TreeItem) => ProjectFolder | undefined;
  setExpanded: (item: TreeItem, open: boolean) => void;
  collapseAll: (projectId: string) => void;
  /** Reads the open folders of a project again. */
  refresh: (projectId: string) => Promise<void>;
  /** Opens the folders that lead to it and scrolls to it. */
  reveal: (item: TreeItem) => void;
  revealed: (TreeItem & { nonce: number }) | null;
  /** Keeps the tree up to date while it is shown; returns the function that ends it. */
  watch: () => () => void;
}

/** The projects, and the folders that are open in the tree. */
export function useProjects(): Projects {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set(readStorage<string[]>(EXPANDED_KEY, [])));
  const [folders, setFolders] = useState<Record<string, ProjectFolder>>({});
  const [revealed, setRevealed] = useState<Projects['revealed']>(null);
  const [watchers, setWatchers] = useState(0);
  const lastList = useRef('');
  const current = useRef({ projects, expanded });
  useEffect(() => {
    current.current = { projects, expanded };
  });

  const reload = useCallback(async () => {
    try {
      const list = await projectsApi.list();
      const text = JSON.stringify(list);
      if (text !== lastList.current) setProjects(list);
      lastList.current = text;
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'The projects could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void reload());
    const onFocus = () => void reload();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [reload]);

  const load = useCallback(async (projectId: string, paths: string[]) => {
    const loaded = await projectsApi.folders(projectId, paths).catch(() => []);
    setFolders((previous) => {
      const changed = loaded.filter((folder) => JSON.stringify(previous[keyOf({ projectId, path: folder.path })]) !== JSON.stringify(folder));
      return changed.length === 0 ? previous : { ...previous, ...Object.fromEntries(changed.map((folder) => [keyOf({ projectId, path: folder.path }), folder])) };
    });
  }, []);

  const change = useCallback((edit: (keys: Set<string>) => void) => {
    setExpandedKeys((previous) => {
      const next = new Set(previous);
      edit(next);
      writeStorage(EXPANDED_KEY, [...next]);
      return next;
    });
  }, []);

  const refresh = useCallback(
    async (projectId: string) => {
      const keys = current.current.expanded;
      const paths = [...keys].filter((key) => key.startsWith(`${projectId}/`)).map((key) => key.slice(projectId.length + 1));
      // Only what is to be seen: the folders around it are open too.
      const shown = paths.filter((path) => path === '' || (keys.has(`${projectId}/`) && foldersTo(path).every((folder) => keys.has(`${projectId}/${folder}`))));
      if (shown.length > 0) await load(projectId, shown);
    },
    [load],
  );

  const watched = watchers > 0;
  useEffect(() => {
    if (!watched) return;
    let busy = false;
    const ask = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      await Promise.all((current.current.projects ?? []).filter(({ missing }) => !missing).map(({ id }) => refresh(id)));
      busy = false;
    };
    void ask();
    const timer = window.setInterval(() => void ask(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [watched, refresh, projects]);

  const watch = useCallback(() => {
    setWatchers((count) => count + 1);
    return () => setWatchers((count) => count - 1);
  }, []);

  const setExpanded = useCallback(
    (item: TreeItem, open: boolean) => {
      if (open) void load(item.projectId, [item.path]);
      change((keys) => void (open ? keys.add(keyOf(item)) : keys.delete(keyOf(item))));
    },
    [change, load],
  );

  const collapseAll = useCallback(
    (projectId: string) =>
      change((keys) => {
        for (const key of [...keys]) if (key.startsWith(`${projectId}/`) && key !== `${projectId}/`) keys.delete(key);
      }),
    [change],
  );

  const reveal = useCallback(
    (item: TreeItem) => {
      const paths = ['', ...foldersTo(item.path)];
      void load(item.projectId, paths);
      change((keys) => paths.forEach((path) => keys.add(keyOf({ projectId: item.projectId, path }))));
      setRevealed({ ...item, nonce: Date.now() });
    },
    [change, load],
  );

  const folderOf = useCallback((item: TreeItem): ProjectFolder | undefined => folders[keyOf(item)], [folders]);

  return { projects, error, reload, expanded, folderOf, setExpanded, collapseAll, refresh, reveal, revealed, watch };
}
