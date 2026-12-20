import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { isExtraWindow, newWindowId, takeWindowTabs, workspaceKey } from '../lib/appWindow';
import {
  activate,
  afterClose,
  focusGroup as focusGroupIn,
  moveToGroup,
  parseGroupLayout,
  resolveGroups,
  unsplit as unsplitIn,
  type Group,
  type GroupLayout,
} from '../lib/editorGroups';
import { readStorage, writeStorageText } from '../lib/storage';
import { moveTabTo, pinnedFirst } from '../lib/tabOrder';
import type { BaseTab, TabKindDefinition } from './types';

/** This window's tabs (the main window and each extra window have their own). */
const STORAGE_KEY = workspaceKey();

interface PersistedWorkspace {
  tabs: Array<Record<string, unknown>>;
  activeTabId: string | null;
  /** Split editor groups. */
  groups?: GroupLayout;
}

/**
 * The workspace changes on every keystroke: it is written at most this often,
 * and on close.
 */
const PERSIST_DELAY_MS = 600;
/** Last JSON written; result-only changes (running, results) write nothing. */
let lastPersisted: string | null = null;

export interface TabStoreConfig<T extends BaseTab> {
  kinds: Array<TabKindDefinition<T>>;
  /** The tab opened when none is left; `first`: the workspace was empty at start. */
  createDefaultTab(first: boolean): T;
}

const findKind = <T extends BaseTab>(kinds: Array<TabKindDefinition<T>>, tab: { kind?: unknown }) =>
  kinds.find((definition) => definition.kind === tab.kind);

const serializeTab = <T extends BaseTab>(kinds: Array<TabKindDefinition<T>>, tab: T) =>
  findKind(kinds, tab)?.serialize(tab) ?? null;

/** Tabs from their stored form (unknown entries are dropped). */
function reviveTabs<T extends BaseTab>(
  kinds: Array<TabKindDefinition<T>>,
  stored: PersistedWorkspace['tabs'] | undefined,
): T[] {
  return (Array.isArray(stored) ? stored : []).flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const tab = findKind(kinds, entry)?.revive(entry);
    return tab ? [tab] : [];
  });
}

/** The tabs with one moved to `toIndex` among its group's tabs (pinned tabs stay first). */
function reorderInGroup<T extends BaseTab>(tabs: T[], layout: GroupLayout, id: string, toIndex: number): T[] {
  const view = resolveGroups(tabs, layout);
  const others = view.tabsOf(view.groupOf(id)).filter((tab) => tab.id !== id);
  const without = tabs.filter((tab) => tab.id !== id);
  const anchor = others[toIndex];
  const globalIndex = anchor
    ? without.indexOf(anchor)
    : others.length
      ? without.indexOf(others[others.length - 1]) + 1
      : without.length;
  return moveTabTo(tabs, id, globalIndex);
}

/**
 * Tabs of the window, whatever module they belong to: order, pinning, split
 * editor groups, persistence and moving tabs between windows. What a tab
 * contains is up to its module (see {@link TabKindDefinition}).
 */
export function useTabStore<T extends BaseTab>(config: TabStoreConfig<T>) {
  const configRef = useRef(config);
  useEffect(() => {
    configRef.current = config;
  });

  // Read in callbacks and effects only (the kinds do not change while the app runs).
  const kindOf = (tab: { kind?: unknown }) => findKind(configRef.current.kinds, tab);
  const serialize = (tab: T) => serializeTab(configRef.current.kinds, tab);
  const revive = (stored: PersistedWorkspace['tabs'] | undefined) => reviveTabs(configRef.current.kinds, stored);

  const persist = (tabs: T[], groups: GroupLayout) => {
    const ids = new Set(tabs.map((tab) => tab.id));
    const data: PersistedWorkspace = {
      activeTabId: resolveGroups(tabs, groups).activeTabId,
      tabs: tabs.flatMap((tab) => {
        const stored = serialize(tab);
        return stored ? [stored] : [];
      }),
      groups: { ...groups, side: groups.side.filter((id) => ids.has(id)) },
    };

    const json = JSON.stringify(data);
    if (json === lastPersisted) return;
    lastPersisted = json;
    writeStorageText(STORAGE_KEY, json);
  };

  const [initial] = useState(() => {
    const stored = readStorage<PersistedWorkspace | null>(STORAGE_KEY, null);
    const tabs = reviveTabs(config.kinds, stored?.tabs);

    if (tabs.length === 0) {
      // An extra window starts with a blank tab (its tabs come from the main window).
      const first = config.createDefaultTab(!isExtraWindow);
      return { tabs: [first], groups: { side: [], active: [first.id, null], focused: 0 } as GroupLayout };
    }

    const groups = stored?.groups
      ? parseGroupLayout(stored.groups)
      : { side: [], active: [stored?.activeTabId ?? null, null] as GroupLayout['active'], focused: 0 as const };
    return { tabs, groups };
  });
  const [tabs, setTabsState] = useState<T[]>(initial.tabs);
  const [groups, setGroups] = useState<GroupLayout>(initial.groups);

  // Gives async operations access to the current tabs.
  const tabsRef = useRef(tabs);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  /** Never leaves the window without a tab. */
  const setTabs: Dispatch<SetStateAction<T[]>> = useCallback((next) => {
    setTabsState((previous) => {
      const value = typeof next === 'function' ? next(previous) : next;
      return value.length > 0 ? value : [configRef.current.createDefaultTab(false)];
    });
  }, []);

  /**
   * Makes a tab active (in its group, which gets the focus); a tab just added
   * joins the focused group. Accepts an updater of the focused group's active id.
   */
  const setActiveTabId = useCallback((next: string | null | ((active: string | null) => string | null)) => {
    setGroups((previous) => {
      const current = tabsRef.current;
      const id = typeof next === 'function' ? next(resolveGroups(current, previous).activeTabId) : next;
      return activate(previous, current, id);
    });
  }, []);

  const groupsRef = useRef(groups);
  useEffect(() => {
    groupsRef.current = groups;
    const timer = window.setTimeout(() => persist(tabs, groups), PERSIST_DELAY_MS);
    return () => window.clearTimeout(timer);
    // persist reads only the kind definitions, through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, groups]);

  // Write pending changes when the window closes or reloads.
  useEffect(() => {
    const flush = () => persist(tabsRef.current, groupsRef.current);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      flush();
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateTab = useCallback(<U extends T>(id: string, patch: Partial<U>) => {
    setTabs((previous) => previous.map((tab) => (tab.id === id ? ({ ...tab, ...patch } as T) : tab)));
  }, [setTabs]);

  /** Adds a tab (after the others, or right after `after`) and makes it active. */
  const addTab = useCallback(
    (tab: T, options: { after?: string } = {}) => {
      setTabs((previous) => {
        const index = options.after ? previous.findIndex((item) => item.id === options.after) : -1;
        if (index === -1) return [...previous, tab];
        const next = [...previous];
        next.splice(index + 1, 0, tab);
        return pinnedFirst(next);
      });
      setActiveTabId(tab.id);
      return tab.id;
    },
    [setActiveTabId, setTabs],
  );

  /** Closes the tab without asking (the caller asks first); its kind releases what it holds. */
  const closeTab = useCallback((id: string) => {
    const current = tabsRef.current;
    const closing = current.find((tab) => tab.id === id);
    if (!closing) return;
    kindOf(closing)?.dispose?.(closing);
    setTabs(current.filter((tab) => tab.id !== id));
    setGroups((previous) => afterClose(previous, current, id));
  }, [setTabs]);

  /** Moves a tab (drag and drop in the tab bar). */
  const moveTab = useCallback((id: string, toIndex: number) => {
    setTabs((previous) => moveTabTo(previous, id, toIndex));
  }, [setTabs]);

  const setTabPinned = useCallback((id: string, pinned: boolean) => {
    setTabs((previous) =>
      pinnedFirst(previous.map((tab) => (tab.id === id ? { ...tab, pinned: pinned || undefined } : tab))),
    );
  }, [setTabs]);

  /** Moves a tab within its group: `toIndex` is its position in the group after the move. */
  const moveTabInGroup = useCallback((id: string, toIndex: number) => {
    setTabs((previous) => reorderInGroup(previous, groupsRef.current, id, toIndex));
  }, [setTabs]);

  /** Moves a tab to the left or right group (creating the split), optionally at a position there. */
  const moveTabToGroup = useCallback((id: string, group: Group, toIndex?: number) => {
    // A tab opened in the same event is not in tabsRef yet: it counts as the last tab on the left.
    const current = tabsRef.current.some((tab) => tab.id === id)
      ? tabsRef.current
      : [...tabsRef.current, { id } as T];
    const layout = moveToGroup(groupsRef.current, current, id, group);
    groupsRef.current = layout;
    setGroups(layout);
    if (toIndex !== undefined) setTabs((previous) => reorderInGroup(previous, layout, id, toIndex));
  }, [setTabs]);

  const focusGroup = useCallback((group: Group) => {
    setGroups((previous) => focusGroupIn(previous, tabsRef.current, group));
  }, []);

  const unsplit = useCallback(() => {
    setGroups((previous) => unsplitIn(previous, tabsRef.current));
  }, []);

  /**
   * Moves a tab to a new window (written under the window's storage key, then
   * removed here without disposing it: the window takes it over). Returns the
   * window id, or why the tab cannot move now.
   */
  const detachTab = useCallback((id: string): { windowId: string } | { error: string } => {
    const current = tabsRef.current;
    const tab = current.find((item) => item.id === id);
    if (!tab) return { error: 'The tab is no longer open.' };
    const blocker = kindOf(tab)?.detachBlocker?.(tab);
    if (blocker) return { error: blocker };
    const stored = serialize(tab);
    if (!stored) return { error: 'This tab cannot move to another window.' };
    const windowId = newWindowId();
    writeStorageText(
      workspaceKey(windowId),
      JSON.stringify({ tabs: [stored], activeTabId: tab.id } satisfies PersistedWorkspace),
    );
    setTabs(current.filter((item) => item.id !== id));
    setGroups((previous) => afterClose(previous, current, id));
    return { windowId };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setTabs]);

  /** Takes back the tabs of a closed window (they open in the focused group). Returns how many. */
  const adoptWindowTabs = useCallback(
    (windowId: string): number => {
      const stored = takeWindowTabs<PersistedWorkspace>(windowId);
      const known = new Set(tabsRef.current.map((tab) => tab.id));
      // Blank tabs (a window's starting tab) are not worth bringing back.
      const adopted = revive(stored?.tabs).filter((tab) => !known.has(tab.id) && !kindOf(tab)?.isBlank?.(tab));
      if (adopted.length === 0) return 0;
      setTabs((previous) => [...previous, ...adopted]);
      const focus = adopted.find((tab) => tab.id === stored?.activeTabId) ?? adopted[0];
      // All of them join the focused group; the window's active tab is shown.
      for (const tab of adopted) setActiveTabId(tab.id);
      setActiveTabId(focus.id);
      return adopted.length;
    },
    [setActiveTabId, setTabs],
  );

  const view = resolveGroups(tabs, groups);

  return {
    tabs,
    /** Current tabs for async work (not a render value). */
    tabsRef,
    setTabs,
    activeTabId: view.activeTabId,
    setActiveTabId,
    /** Split editor state: groups, their tabs and active tabs, the focused group. */
    groups: view,
    updateTab,
    addTab,
    closeTab,
    moveTab,
    setTabPinned,
    moveTabInGroup,
    moveTabToGroup,
    focusGroup,
    unsplit,
    detachTab,
    adoptWindowTabs,
  };
}

export type TabStore<T extends BaseTab = BaseTab> = ReturnType<typeof useTabStore<T>>;
