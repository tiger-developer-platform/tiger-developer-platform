import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { isExtraWindow, newWindowId, takeWindowTabs, workspaceKey } from '../lib/appWindow';
import {
  activate,
  afterClose,
  focusGroup as focusGroupIn,
  layoutOf,
  moveToGroup,
  parseGroupLayout,
  parseScopedLayouts,
  resolveGroups,
  unsplit as unsplitIn,
  withLayout,
  type Group,
  type GroupLayout,
  type Layouts,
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
  /** Groups of each scope (see `TabStoreConfig.scope`). */
  scopedGroups?: Record<string, GroupLayout>;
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
  /**
   * Shows only the tabs of one scope (a module), with groups and an active tab
   * of its own; the other tabs stay open. Null: all tabs are shown.
   */
  scope: {
    current: string;
    of(tab: T): string;
    /** A tab of another scope was opened or selected: show that one. */
    enter(scope: string): void;
  } | null;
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

/** The tabs with one moved to `toIndex` among its group's tabs that are shown (pinned tabs stay first). */
function reorderInGroup<T extends BaseTab>(tabs: T[], shown: (tab: T) => boolean, layout: GroupLayout, id: string, toIndex: number): T[] {
  const view = resolveGroups(tabs.filter(shown), layout);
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

  const persist = (tabs: T[], { shared, scoped }: Layouts) => {
    const ids = new Set(tabs.map((tab) => tab.id));
    const known = (layout: GroupLayout): GroupLayout => ({ ...layout, side: layout.side.filter((id) => ids.has(id)) });
    const scopes = Object.entries(scoped);
    const data: PersistedWorkspace = {
      activeTabId: resolveGroups(tabs, shared).activeTabId,
      tabs: tabs.flatMap((tab) => {
        const stored = serialize(tab);
        return stored ? [stored] : [];
      }),
      groups: known(shared),
      ...(scopes.length ? { scopedGroups: Object.fromEntries(scopes.map(([scope, layout]) => [scope, known(layout)])) } : {}),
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
      return { tabs: [first], layouts: { shared: { side: [], active: [first.id, null], focused: 0 }, scoped: {} } as Layouts };
    }

    const groups = stored?.groups
      ? parseGroupLayout(stored.groups)
      : { side: [], active: [stored?.activeTabId ?? null, null] as GroupLayout['active'], focused: 0 as const };
    return { tabs, layouts: { shared: groups, scoped: parseScopedLayouts(stored?.scopedGroups) } as Layouts };
  });
  const [tabs, setTabsState] = useState<T[]>(initial.tabs);
  const [layouts, setLayouts] = useState<Layouts>(initial.layouts);

  // Gives async operations access to the current tabs.
  const tabsRef = useRef(tabs);
  /** Tabs added since the last render, which are not in `tabsRef` yet. */
  const added = useRef(new Map<string, T>());
  useEffect(() => {
    tabsRef.current = tabs;
    added.current.clear();
  }, [tabs]);

  /** The scope a tab is shown in; for null or an unknown tab the current one. */
  const scopeFor = useCallback((id: string | null): string | null => {
    const { scope } = configRef.current;
    if (!scope) return null;
    const tab = id === null ? undefined : (tabsRef.current.find((item) => item.id === id) ?? added.current.get(id));
    return tab ? scope.of(tab) : scope.current;
  }, []);
  const isIn = useCallback((scope: string | null) => (tab: T) => scope === null || configRef.current.scope?.of(tab) === scope, []);

  /** Changes the groups of the scope this tab is in (null: the current one). */
  const changeGroups = useCallback(
    (id: string | null, change: (layout: GroupLayout, tabs: T[]) => GroupLayout) => {
      const scope = scopeFor(id);
      const shown = tabsRef.current.filter(isIn(scope));
      setLayouts((previous) => withLayout(previous, scope, change(layoutOf(previous, scope), shown)));
    },
    [isIn, scopeFor],
  );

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
    if (typeof next === 'function') {
      changeGroups(null, (layout, shown) => activate(layout, shown, next(resolveGroups(shown, layout).activeTabId)));
      return;
    }
    changeGroups(next, (layout, shown) => activate(layout, shown, next));
    const scope = scopeFor(next);
    if (scope === null || next === null) return;
    // Also the active tab once all tabs are shown again.
    const current = tabsRef.current;
    setLayouts((previous) => ({ ...previous, shared: activate(previous.shared, current, next) }));
    configRef.current.scope?.enter(scope);
  }, [changeGroups, scopeFor]);

  const layoutsRef = useRef(layouts);
  useEffect(() => {
    layoutsRef.current = layouts;
    const timer = window.setTimeout(() => persist(tabs, layouts), PERSIST_DELAY_MS);
    return () => window.clearTimeout(timer);
    // persist reads only the kind definitions, through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs, layouts]);

  // Write pending changes when the window closes or reloads.
  useEffect(() => {
    const flush = () => persist(tabsRef.current, layoutsRef.current);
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
      added.current.set(tab.id, tab);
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
    changeGroups(id, (layout, before) => afterClose(layout, before, id));
    setTabs(current.filter((tab) => tab.id !== id));
  }, [changeGroups, setTabs]);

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
    const scope = scopeFor(id);
    setTabs((previous) => reorderInGroup(previous, isIn(scope), layoutOf(layoutsRef.current, scope), id, toIndex));
  }, [isIn, scopeFor, setTabs]);

  /** Moves a tab to the left or right group (creating the split), optionally at a position there. */
  const moveTabToGroup = useCallback((id: string, group: Group, toIndex?: number) => {
    // A tab opened in the same event is not in tabsRef yet: it counts as the last tab on the left.
    const scope = scopeFor(id);
    const shown = tabsRef.current.filter(isIn(scope));
    const current = shown.some((tab) => tab.id === id) ? shown : [...shown, { id } as T];
    const layout = moveToGroup(layoutOf(layoutsRef.current, scope), current, id, group);
    layoutsRef.current = withLayout(layoutsRef.current, scope, layout);
    setLayouts((previous) => withLayout(previous, scope, layout));
    if (toIndex !== undefined) setTabs((previous) => reorderInGroup(previous, isIn(scope), layout, id, toIndex));
  }, [isIn, scopeFor, setTabs]);

  const focusGroup = useCallback((group: Group) => {
    changeGroups(null, (layout, shown) => focusGroupIn(layout, shown, group));
  }, [changeGroups]);

  const unsplit = useCallback(() => {
    changeGroups(null, unsplitIn);
  }, [changeGroups]);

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
    changeGroups(id, (layout, before) => afterClose(layout, before, id));
    setTabs(current.filter((item) => item.id !== id));
    return { windowId };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeGroups, setTabs]);

  /** Takes back the tabs of a closed window (they open in the focused group). Returns how many. */
  const adoptWindowTabs = useCallback(
    (windowId: string): number => {
      const stored = takeWindowTabs<PersistedWorkspace>(windowId);
      const known = new Set(tabsRef.current.map((tab) => tab.id));
      // Blank tabs (a window's starting tab) are not worth bringing back.
      const adopted = revive(stored?.tabs).filter((tab) => !known.has(tab.id) && !kindOf(tab)?.isBlank?.(tab));
      if (adopted.length === 0) return 0;
      for (const tab of adopted) added.current.set(tab.id, tab);
      setTabs((previous) => [...previous, ...adopted]);
      const focus = adopted.find((tab) => tab.id === stored?.activeTabId) ?? adopted[0];
      // All of them join the focused group; the window's active tab is shown.
      for (const tab of adopted) setActiveTabId(tab.id);
      setActiveTabId(focus.id);
      return adopted.length;
    },
    [setActiveTabId, setTabs],
  );

  const { scope } = config;
  const shownTabs = scope ? tabs.filter((tab) => scope.of(tab) === scope.current) : tabs;
  const view = resolveGroups(shownTabs, layoutOf(layouts, scope?.current ?? null));

  return {
    tabs,
    /** The tabs in the tab bar: all, or those of the current scope. */
    shownTabs,
    /** Current tabs for async work (not a render value). */
    tabsRef,
    setTabs,
    /** Null when the current scope has no tab. */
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
