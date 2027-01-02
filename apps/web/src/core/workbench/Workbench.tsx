import { useEffect, useMemo, useRef, useState } from 'react';

import { setPasswordPrompt } from '../api/client';
import AboutDialog from '../components/AboutDialog';
import AppMenuBar from '../components/AppMenuBar';
import MemoryIndicator from '../components/MemoryIndicator';
import PasswordPromptDialog from '../components/PasswordPromptDialog';
import ResizeHandle from '../components/ResizeHandle';
import { useRestoreResult } from '../backup/useRestoreResult';
import SettingsDialog from '../components/SettingsDialog';
import DialogHost from '../components/DialogHost';
import { alertDialog } from '../lib/dialogs';
import TabsBar, { TAB_DRAG_TYPE } from '../components/TabsBar';
import { UpdateIndicator } from '../components/UpdateIndicator';
import { useAppUpdates } from '../hooks/useAppUpdates';
import { SettingsContext, useApplyAppearance, useSettings } from '../hooks/useSettings';
import { readStorage, writeStorage } from '../lib/storage';
import { Circle, Columns2, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, Terminal, X, Zap } from '../icons';
import { isExtraWindow, openAppWindow, startHeartbeat, watchExtraWindows } from '../lib/appWindow';
import type { Group } from '../lib/editorGroups';
import { DEFAULT_LAYOUT, setLayout, useLayoutSizes } from '../lib/layout';
import { formatShortcut, useMenuShortcuts, useSystemMenuBar, type MenuDefinition, type MenuEntry } from '../lib/menu';
import { shortcutFor, shortcutFromEvent, type CommandId } from '../lib/shortcuts';
import { tabsToClose } from '../lib/tabOrder';
import { ThemeContext, useResolvedTheme } from '../lib/theme';
import type {
  BaseTab,
  ModuleWorkbench,
  PaletteCommand,
  QuickOpenState,
  ShellApi,
  WorkbenchModule,
  WorkbenchPanel,
} from './types';
import { usePanel } from './usePanel';
import { useTabStore } from './useTabStore';

const desktop = window.desktopAPI;
const isMac = desktop?.platform === 'darwin';
/** On the Windows/Linux desktop, menus are drawn in the title bar (macOS uses the system menu). */
const showMenuBar = Boolean(desktop?.windowCommand) && !isMac;

const windowCommand = (command: DesktopWindowCommand) => void desktop?.windowCommand?.(command);

const APP_NAME = 'Tiger Developer Platform';
/** Module whose sidebar panel is shown. */
const SIDEBAR_KEY = 'tiger.sidebar';

interface WorkbenchProps {
  modules: WorkbenchModule[];
  /**
   * Runs each module's `useWorkbench` hook, always in the same order (hooks
   * cannot be called in a loop over a prop).
   */
  useModules: (shell: ShellApi) => ModuleWorkbench[];
  /** The panel at the bottom; only in the main window. */
  panel?: WorkbenchPanel;
}

/**
 * The window: title bar and menus, sidebar, one or two tab groups, status bar,
 * Settings, About and Quick Open. What is inside comes from the modules.
 */
export default function Workbench({ modules, useModules, panel: bottomPanel }: WorkbenchProps) {
  const panel = isExtraWindow ? undefined : bottomPanel;
  const { settings, updateSettings } = useSettings();
  const theme = useResolvedTheme(settings.theme);
  useApplyAppearance(settings);

  /** The module of the default tab: also its panel is shown at first, and its palette lists the commands. */
  const mainIndex = Math.max(0, modules.findIndex((item) => item.createDefaultTab));
  const [sidebarModule, setSidebarModule] = useState<string | null>(() => readStorage<string | null>(SIDEBAR_KEY, null) ?? modules[mainIndex].id);
  useEffect(() => writeStorage(SIDEBAR_KEY, sidebarModule), [sidebarModule]);
  /**
   * With this setting, the module of the sidebar is the only one whose tabs are
   * shown. Not in extra windows, which have just the tabs moved there.
   */
  const tabsPerModule = settings.tabsPerModule && !isExtraWindow;
  const currentModule = modules.find((item) => item.id === sidebarModule) ?? modules[0];

  const tabs = useTabStore<BaseTab>({
    kinds: modules.flatMap((module) => module.tabKinds),
    createDefaultTab: (first) => {
      const module = modules[mainIndex];
      if (!module.createDefaultTab) throw new Error('No module opens a default tab.');
      return module.createDefaultTab(first);
    },
    scope: tabsPerModule
      ? {
          current: currentModule.id,
          of: (tab) => modules.find((item) => item.tabKinds.some((definition) => definition.kind === tab.kind))?.id ?? modules[0].id,
          enter: setSidebarModule,
        }
      : null,
  });

  /** Shortcut from settings ('' = disabled → not shown in the menu). */
  const key = (id: CommandId) => shortcutFor(id, settings.shortcuts) || undefined;

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const revealSidebar = (moduleId: string) => {
    setSidebarModule(moduleId);
    setSidebarOpen(true);
  };
  /** Quick Open palette (Ctrl+P), with the text it opens with (">" = commands). */
  const [quickOpen, setQuickOpen] = useState<QuickOpenState | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Page the Settings window opens on (null: the first one). */
  const [settingsPage, setSettingsPage] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const { ref: panelRef, ...panelState } = usePanel();
  const mainRef = useRef<HTMLElement>(null);
  const appUpdates = useAppUpdates();
  const layout = useLayoutSizes();
  const editorAreaRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  /** Split editor drop zone under a dragged tab (left or right group). */
  const [splitDrop, setSplitDrop] = useState<Group | null>(null);

  /** Passwords missing from the OS credential store, asked one at a time. */
  const [passwordPrompts, setPasswordPrompts] = useState<
    Array<{ connectionId: string; connectionName: string; resolve: (password: string | null) => void }>
  >([]);

  useEffect(() => {
    setPasswordPrompt(
      (request) => new Promise((resolve) => setPasswordPrompts((queue) => [...queue, { ...request, resolve }])),
    );
    return () => setPasswordPrompt(null);
  }, []);

  const answerPasswordPrompt = (password: string | null) => {
    const [current] = passwordPrompts;
    if (!current) return;
    setPasswordPrompts((queue) => queue.slice(1));
    current.resolve(password);
  };

  useRestoreResult();

  // Window control colors follow the theme.
  useEffect(() => {
    desktop?.setTheme?.(theme);
  }, [theme]);

  /** Split editor groups (one group when there is no split). */
  const { groups } = tabs;
  /** Tabs on screen: the active tab of each group. */
  const visibleTabIds = new Set(
    [groups.activeOf(0), ...(groups.split ? [groups.activeOf(1)] : [])].filter((id): id is string => id !== null),
  );
  const activeTab = tabs.tabs.find((tab) => tab.id === tabs.activeTabId);

  const shell: ShellApi = {
    settings,
    tabs,
    visibleTabIds,
    key,
    sidebarOpen,
    setSidebarOpen,
    revealSidebar,
    openSettings: (section) => {
      setSettingsPage(section ?? null);
      setSettingsOpen(true);
    },
    quickOpen,
    setQuickOpen,
    openTerminal: panel ? (folder) => panelState.ask({ folder }) : undefined,
    showTerminal: panel ? (terminalId) => panelState.ask({ terminalId }) : undefined,
  };

  const contributions = useModules(shell);
  const ownerOf = (tab: BaseTab) => contributions.find((module) => module.owns(tab));
  const primary = contributions[mainIndex];
  /** Sidebar panels of the modules, in module order. */
  const sidebars = contributions.flatMap((module, index) =>
    module.sidebar ? [{ moduleId: modules[index].id, ...module.sidebar }] : [],
  );
  const sidebar = sidebars.find((item) => item.moduleId === sidebarModule) ?? sidebars[0];
  /** The Settings window shows the selected panel's module pages next to the shared ones. */
  const settingsModule = (() => {
    const module = modules.find((item) => item.id === sidebar?.moduleId) ?? modules[0];
    return module?.settingsSections?.length ? { label: module.label, sections: module.settingsSections } : undefined;
  })();
  /** Activity bar click: switches panels, or hides the sidebar when its panel is already shown. */
  const toggleSidebarPanel = (moduleId: string) => {
    if (sidebarOpen && sidebar?.moduleId === moduleId) setSidebarOpen(false);
    else revealSidebar(moduleId);
  };
  const presentTab = (tab: BaseTab) =>
    ownerOf(tab)?.presentTab(tab) ?? { label: tab.kind, tooltip: tab.kind, icon: null };
  const activeTabTitle = activeTab ? (presentTab(activeTab).title ?? presentTab(activeTab).label) : null;

  // ---------------------------------------------------------------------------
  // Tabs
  // ---------------------------------------------------------------------------

  const closeTab = async (id: string) => {
    const tab = tabs.tabs.find((item) => item.id === id);
    if (!tab) return;
    const owner = ownerOf(tab);
    if (owner?.canCloseTab && !(await owner.canCloseTab(tab))) return;
    tabs.closeTab(id);
  };

  /** Closes several tabs one by one (each may ask about unsaved changes). */
  const closeTabs = async (ids: string[]) => {
    for (const id of ids) await closeTab(id);
  };

  /** A new tab of the module that owns `beside` (or the main module, or the one whose tabs are shown). */
  const newTab = (beside?: BaseTab, split = false) => {
    const fallback = tabsPerModule ? contributions[modules.indexOf(currentModule)] : primary;
    return ((beside && ownerOf(beside)) || fallback).newTab(beside, split);
  };

  /**
   * Moves the tab to the other group (moving the last tab of a group joins the
   * groups). Without a split and with a single tab there is nothing to move:
   * a new tab like it opens on the right.
   */
  const splitTab = (id: string) => {
    const tab = tabs.tabs.find((item) => item.id === id);
    if (!tab) return;
    const from = groups.groupOf(id);
    if (groups.split || groups.tabsOf(from).length > 1) {
      tabs.moveTabToGroup(id, from === 0 ? 1 : 0);
      return;
    }
    const created = newTab(tab, true);
    if (created === null) return;
    tabs.moveTabToGroup(created, from === 0 ? 1 : 0);
  };

  const moveTabToNewWindow = async (id: string, position?: { x: number; y: number }) => {
    const result = tabs.detachTab(id);
    if ('error' in result) {
      void alertDialog(result.error);
      return;
    }
    if (!(await openAppWindow(result.windowId, position))) {
      // The window could not open (pop-up blocked): the tab comes back.
      tabs.adoptWindowTabs(result.windowId);
      void alertDialog('The new window could not be opened. Allow pop-ups for this page and try again.');
    }
  };

  // The main window takes back the tabs of extra windows that close; extra windows report they are open.
  const { adoptWindowTabs } = tabs;
  const contributionsRef = useRef(contributions);
  useEffect(() => {
    contributionsRef.current = contributions;
  });
  useEffect(() => {
    if (isExtraWindow) return startHeartbeat();
    return watchExtraWindows((windowId) => {
      if (adoptWindowTabs(windowId) > 0) {
        for (const module of contributionsRef.current) module.onTabsAdopted?.();
      }
    });
  }, [adoptWindowTabs]);

  const tabMenu = (tab: BaseTab): MenuEntry[] => {
    // "Close Others / to the Right / All" act within the tab's group.
    const groupTabs = groups.tabsOf(groups.groupOf(tab.id));
    return [
      ...(ownerOf(tab)?.tabMenu?.(tab) ?? []),
      { label: tab.pinned ? 'Unpin Tab' : 'Pin Tab', onSelect: () => tabs.setTabPinned(tab.id, !tab.pinned) },
      { separator: true },
      {
        label: !groups.split ? 'Split Right' : groups.groupOf(tab.id) === 0 ? 'Move to Right Group' : 'Move to Left Group',
        shortcut: tab.id === tabs.activeTabId ? key('splitEditor') : undefined,
        onSelect: () => splitTab(tab.id),
      },
      { label: 'Move to New Window', onSelect: () => void moveTabToNewWindow(tab.id) },
      ...(groups.split ? [{ label: 'Join Groups', onSelect: tabs.unsplit } satisfies MenuEntry] : []),
      { separator: true },
      { label: 'Close', shortcut: key('closeTab'), onSelect: () => void closeTab(tab.id) },
      {
        label: 'Close Others',
        disabled: tabsToClose(groupTabs, tab.id, 'others').length === 0,
        onSelect: () => void closeTabs(tabsToClose(groupTabs, tab.id, 'others')),
      },
      {
        label: 'Close to the Right',
        disabled: tabsToClose(groupTabs, tab.id, 'right').length === 0,
        onSelect: () => void closeTabs(tabsToClose(groupTabs, tab.id, 'right')),
      },
      {
        label: 'Close All',
        disabled: tabsToClose(groupTabs, null, 'all').length === 0,
        onSelect: () => void closeTabs(tabsToClose(groupTabs, null, 'all')),
      },
    ];
  };

  // ---------------------------------------------------------------------------
  // Menu (File / Edit / View / Window / Help)
  // ---------------------------------------------------------------------------

  /**
   * Entries of the modules for a menu slot, each module's group followed by a
   * separator; with `moduleId`, only that module's.
   */
  const moduleEntries = (slot: 'file' | 'viewPanels' | 'viewTools', moduleId?: string): MenuEntry[] =>
    contributions.flatMap((module, index) => {
      if (moduleId && modules[index].id !== moduleId) return [];
      const entries = module.menus?.[slot] ?? [];
      return entries.length ? [...entries, { separator: true } satisfies MenuEntry] : [];
    });

  /**
   * The File menu: the entries of one module (the selected sidebar panel's) in
   * the menu bar, of every module for shortcuts and the command palette, and
   * the app's own entries in both.
   */
  const fileMenu = (moduleId?: string): MenuDefinition => ({
    label: 'File',
    items: [
      ...moduleEntries('file', moduleId),
      {
        label: 'Close Tab',
        shortcut: key('closeTab'),
        global: true,
        disabled: !activeTab,
        onSelect: () => {
          if (activeTab) void closeTab(activeTab.id);
        },
      },
      {
        label: 'Close All Tabs',
        disabled: tabsToClose(tabs.shownTabs, null, 'all').length === 0,
        onSelect: () => void closeTabs(tabsToClose(tabs.shownTabs, null, 'all')),
      },
      { separator: true },
      {
        label: 'Settings…',
        role: 'settings',
        shortcut: key('settings'),
        global: true,
        onSelect: () => shell.openSettings(),
      },
      { separator: true },
      { label: 'Exit', shortcut: 'Alt+F4', role: 'quit', onSelect: () => windowCommand('quit') },
    ],
  });

  const menus: MenuDefinition[] = [
    fileMenu(),
    {
      label: 'Edit',
      items: [
        { label: 'Undo', shortcut: 'Ctrl+Z', role: 'undo', onSelect: () => windowCommand('undo') },
        { label: 'Redo', shortcut: 'Ctrl+Y', role: 'redo', onSelect: () => windowCommand('redo') },
        { separator: true },
        { label: 'Cut', shortcut: 'Ctrl+X', role: 'cut', onSelect: () => windowCommand('cut') },
        { label: 'Copy', shortcut: 'Ctrl+C', role: 'copy', onSelect: () => windowCommand('copy') },
        { label: 'Paste', shortcut: 'Ctrl+V', role: 'paste', onSelect: () => windowCommand('paste') },
        { separator: true },
        { label: 'Select All', shortcut: 'Ctrl+A', role: 'selectAll', onSelect: () => windowCommand('selectAll') },
      ],
    },
    {
      label: 'View',
      items: [
        {
          label: 'Sidebar',
          shortcut: key('toggleSidebar'),
          global: true,
          checked: sidebarOpen,
          onSelect: () => setSidebarOpen((open) => !open),
        },
        ...(sidebars.length > 1
          ? sidebars.map(
              (item): MenuEntry => ({
                label: item.label,
                checked: sidebarOpen && sidebar?.moduleId === item.moduleId,
                onSelect: () => toggleSidebarPanel(item.moduleId),
              }),
            )
          : []),
        ...contributions.flatMap((module) => module.menus?.viewPanels ?? []),
        // Opened by the app-wide key handler below, also from inside the panel.
        ...(panel ? [{ label: panel.label, shortcut: key('toggleTerminal'), checked: panelState.open, onSelect: () => (panelState.open ? panelState.hide() : panelState.show()) } satisfies MenuEntry] : []),
        { separator: true },
        // Opened by the app-wide key handler below (also in the browser), so not `global` here.
        { label: 'Quick Open…', shortcut: key('quickOpen'), onSelect: () => setQuickOpen({ query: '' }) },
        { label: 'Command Palette…', shortcut: key('commandPalette'), onSelect: () => setQuickOpen({ query: '>' }) },
        { separator: true },
        {
          // Handled by the app-wide key handler (like Quick Open).
          label: 'Split Editor',
          shortcut: key('splitEditor'),
          disabled: !activeTab,
          onSelect: () => {
            if (activeTab) splitTab(activeTab.id);
          },
        },
        { label: 'Join Editor Groups', disabled: !groups.split, onSelect: tabs.unsplit },
        {
          label: 'Move Tab to New Window',
          disabled: !activeTab,
          onSelect: () => {
            if (activeTab) void moveTabToNewWindow(activeTab.id);
          },
        },
        { separator: true },
        ...moduleEntries('viewTools'),
        { label: 'Zoom In', shortcut: 'Ctrl+=', global: true, onSelect: () => windowCommand('zoomIn') },
        { label: 'Zoom Out', shortcut: 'Ctrl+-', global: true, onSelect: () => windowCommand('zoomOut') },
        { label: 'Actual Size', shortcut: 'Ctrl+0', global: true, onSelect: () => windowCommand('resetZoom') },
        { separator: true },
        {
          label: 'Full Screen',
          shortcut: 'F11',
          global: true,
          role: 'togglefullscreen',
          onSelect: () => windowCommand('toggleFullScreen'),
        },
        { separator: true },
        { label: 'Reload', shortcut: 'Ctrl+R', global: true, onSelect: () => windowCommand('reload') },
        {
          label: 'Developer Tools',
          shortcut: 'Ctrl+Shift+I',
          global: true,
          onSelect: () => windowCommand('toggleDevTools'),
        },
      ],
    },
    {
      label: 'Window',
      items: [
        { label: 'Minimize', role: 'minimize', onSelect: () => windowCommand('minimize') },
        { label: 'Maximize / Restore', role: 'zoom', onSelect: () => windowCommand('toggleMaximize') },
        { separator: true },
        { label: 'Close Window', role: 'close', onSelect: () => windowCommand('close') },
      ],
    },
    {
      label: 'Help',
      items: [
        ...(appUpdates.state && appUpdates.state.mode !== 'disabled'
          ? [
              {
                label: 'Check for Updates…',
                role: 'updates' as const,
                onSelect: () => {
                  setAboutOpen(true);
                  void appUpdates.check();
                },
              },
            ]
          : []),
        { label: `About ${APP_NAME}`, role: 'about', onSelect: () => setAboutOpen(true) },
      ],
    },
  ];

  useMenuShortcuts(menus, Boolean(desktop));
  /** The menu bar: File shows the selected sidebar panel's module (all of them when there is no panel). */
  const shownMenus = sidebar ? [fileMenu(sidebar.moduleId), ...menus.slice(1)] : menus;
  useSystemMenuBar(shownMenus);

  // ---------------------------------------------------------------------------
  // Quick Open (Ctrl+P), command palette (Ctrl+Shift+P) and split (app-wide keys)
  // ---------------------------------------------------------------------------

  const appKeys = useRef({ open: key('quickOpen'), commands: key('commandPalette'), split: key('splitEditor'), panel: key('toggleTerminal') });
  const splitActiveTab = useRef(() => undefined as void);
  const panelKey = useRef(() => undefined as void);
  useEffect(() => {
    appKeys.current = { open: key('quickOpen'), commands: key('commandPalette'), split: key('splitEditor'), panel: key('toggleTerminal') };
    panelKey.current = () => {
      if (panel) panelState.toggle();
    };
    splitActiveTab.current = () => {
      if (activeTab) splitTab(activeTab.id);
    };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat) return;
      const pressed = shortcutFromEvent(event, window.desktopAPI?.platform === 'darwin');
      if (!pressed) return;
      const { open, commands, split, panel: panelShortcut } = appKeys.current;
      if (panelShortcut && pressed === panelShortcut) {
        event.preventDefault();
        event.stopPropagation();
        panelKey.current();
        return;
      }
      // Ctrl with one key belongs to the program in the terminal (on macOS the app's keys use Cmd).
      if (/^Ctrl\+.$/.test(pressed) && !event.metaKey && (event.target as Element | null)?.closest?.('[data-terminal]')) return;
      if (split && pressed === split) {
        event.preventDefault();
        event.stopPropagation();
        splitActiveTab.current();
        return;
      }
      if (pressed !== open && pressed !== commands) return;
      // Captured before the editor, so Ctrl+P never prints and works everywhere.
      event.preventDefault();
      event.stopPropagation();
      const query = pressed === commands ? '>' : '';
      setQuickOpen((current) => (current && current.query === query ? null : { query }));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // Ctrl+S saves the active tab even when nothing in it has focus. A focused
  // editor handles the key first (and marks it handled), so it never saves twice.
  const saveActiveTab = useRef<(pressed: string) => boolean>(() => false);
  useEffect(() => {
    saveActiveTab.current = (pressed) => {
      const shortcut = key('saveQuery');
      if (!shortcut || pressed !== shortcut) return false;
      // The modules' Save entries are enabled only for their own active tab.
      const item = fileMenu().items.find((entry) => !('separator' in entry) && entry.shortcut === shortcut && !entry.disabled);
      if (item && !('separator' in item)) item.onSelect();
      return true;
    };
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const pressed = shortcutFromEvent(event, window.desktopAPI?.platform === 'darwin');
      // Also keeps the browser's "Save page" from opening.
      if (pressed && saveActiveTab.current(pressed)) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  /** Menu entries as palette commands ("View: Toggle Sidebar", like other command palettes). */
  const paletteCommands = useMemo((): PaletteCommand[] => {
    if (!quickOpen) return [];
    return menus
      .filter((menu) => menu.label !== 'Edit')
      .flatMap((menu) =>
        menu.items.flatMap((item): PaletteCommand[] =>
          'separator' in item || item.submenu?.length
            ? []
            : [
                {
                  label: `${menu.label}: ${item.checked !== undefined ? 'Toggle ' : ''}${item.label.replace(/…$/, '')}`,
                  group: menu.label,
                  shortcut: item.shortcut,
                  disabled: item.disabled,
                  run: item.onSelect,
                },
              ],
        ),
      );
    // `menus` is rebuilt on every render; commands only need to be current when the palette opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickOpen]);

  /** The palette that is shown: the selected sidebar panel's, if it has one; the commands are always in the main module's. */
  const quickOpenHost = (() => {
    const hosts = contributions.flatMap((module, index) => (module.renderQuickOpen ? [{ id: modules[index].id, module }] : []));
    const commands = quickOpen?.query.startsWith('>') || quickOpen?.scope;
    const wanted = quickOpen?.moduleId ?? (sidebarOpen ? sidebar?.moduleId : undefined);
    return ((!commands && hosts.find(({ id }) => id === wanted)) || (hosts.find(({ id }) => id === modules[mainIndex].id) ?? hosts[0]))?.module;
  })();

  return (
    <SettingsContext.Provider value={settings}>
      <ThemeContext.Provider value={theme}>
        <div className="h-screen flex flex-col bg-(--c-111318) text-(--c-d5d8df) overflow-hidden">
          {/* Title bar: on desktop the window is dragged from this area. */}
          <header
            className={`h-10 shrink-0 flex items-center gap-1 border-b border-(--c-292d36) bg-(--c-171a21) ${
              desktop ? 'app-drag' : ''
            } ${isMac ? 'pl-[78px]' : 'pl-2.5'}`}
          >
            <img src="/favicon.svg" alt="" aria-hidden className="w-5 h-5 mr-1 select-none" draggable={false} />

            {showMenuBar ? (
              <AppMenuBar menus={shownMenus} />
            ) : (
              <span className="px-1 text-[12.5px] font-semibold tracking-wide text-white">{APP_NAME}</span>
            )}

            <div className="h-4 w-px bg-(--c-343946) mx-1.5" />

            <button
              type="button"
              onClick={() => setSidebarOpen((open) => !open)}
              className="p-1.5 rounded-md hover:bg-(--c-292e39) text-gray-400"
              title={`Toggle sidebar (${formatShortcut('Ctrl+B')})`}
            >
              {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>

            {/* Centered: Quick Open search box (the window title is shown in its tooltip). */}
            <div className="flex-1 min-w-0 flex items-center justify-center gap-2 px-4">
              <button
                type="button"
                onClick={() => setQuickOpen({ query: '' })}
                title={showMenuBar ? `${activeTabTitle ? `${activeTabTitle} — ` : ''}${APP_NAME}` : 'Quick Open'}
                className="flex h-7 w-full max-w-[420px] min-w-[180px] items-center gap-2 rounded-md border border-(--c-343946) bg-(--c-111318)/60 px-2.5 text-xs text-gray-500 hover:border-(--c-4b5563) hover:text-gray-300"
              >
                <Search size={13} className="shrink-0" />
                <span className="flex-1 truncate text-left">
                  {activeTabTitle && showMenuBar ? activeTabTitle : (quickOpenHost?.searchPlaceholder ?? 'Search…')}
                </span>
                {key('quickOpen') && (
                  <kbd className="shrink-0 text-[10.5px] text-gray-500">{formatShortcut(key('quickOpen')!)}</kbd>
                )}
              </button>
              {import.meta.env.DEV && (
                <span className="shrink-0 text-[9.5px] px-1.5 py-0.5 rounded bg-(--c-292e39) text-gray-400">DEV</span>
              )}
            </div>

            <div className="flex items-center gap-1">
              <UpdateIndicator updates={appUpdates} />

              {panel && (
                <button
                  type="button"
                  onClick={() => (panelState.open ? panelState.hide() : panelState.show())}
                  title={`${panelState.open ? 'Hide' : 'Show'} ${panel.label.toLowerCase()}${key('toggleTerminal') ? ` (${formatShortcut(key('toggleTerminal')!)})` : ''}`}
                  aria-pressed={panelState.open}
                  className={`p-1.5 rounded-md hover:bg-(--c-292e39) ${panelState.open ? 'text-white' : 'text-gray-400'}`}
                >
                  <Terminal size={16} />
                </button>
              )}

              <button
                type="button"
                onClick={() => shell.openSettings()}
                title="Settings"
                className="p-1.5 rounded-md hover:bg-(--c-292e39) text-gray-400"
              >
                <Settings size={16} />
              </button>
            </div>

            {/* Space for the Windows/Linux window controls (titleBarOverlay). */}
            <div aria-hidden className={showMenuBar ? 'w-[146px] shrink-0' : 'w-2 shrink-0'} />
          </header>

          <div className="flex flex-1 min-h-0">
            {sidebars.length > 1 && (
              <nav
                aria-label="Tools"
                className="w-11 shrink-0 flex flex-col items-center gap-1 border-r border-(--c-292d36) bg-(--c-131620) py-2"
              >
                {sidebars.map((item) => {
                  // With the tabs of one module only, it is marked also while the sidebar is hidden.
                  const active = (sidebarOpen || tabsPerModule) && sidebar?.moduleId === item.moduleId;
                  return (
                    <button
                      key={item.moduleId}
                      type="button"
                      onClick={() => toggleSidebarPanel(item.moduleId)}
                      title={item.label}
                      aria-label={item.label}
                      aria-pressed={active}
                      className={`relative flex size-9 items-center justify-center rounded-md transition ${
                        active ? 'text-white' : 'text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-(--c-d5d8df)'
                      }`}
                    >
                      {active && <span aria-hidden className="absolute -left-1 top-1.5 bottom-1.5 w-0.5 rounded-full bg-blue-500" />}
                      {item.icon}
                    </button>
                  );
                })}
              </nav>
            )}

            {sidebarOpen && sidebar && (
              <aside
                ref={sidebarRef}
                aria-label={sidebar.label}
                style={{ width: layout.sidebarWidth }}
                className="shrink-0 border-r border-(--c-292d36) bg-(--c-171a21) flex flex-col"
              >
                {sidebar.content}
              </aside>
            )}

            {sidebarOpen && sidebar && (
              <ResizeHandle
                orientation="vertical"
                label={`Resize ${sidebar.label}`}
                onResize={(x) => {
                  const left = sidebarRef.current?.getBoundingClientRect().left ?? 0;
                  setLayout({ sidebarWidth: x - left });
                }}
                onStep={(delta) => setLayout({ sidebarWidth: layout.sidebarWidth + delta })}
                onReset={() => setLayout({ sidebarWidth: DEFAULT_LAYOUT.sidebarWidth })}
              />
            )}

            {/* Main workspace: one or two tab groups side by side (split editor). */}
            <main ref={mainRef} className="flex-1 min-w-0 flex flex-col">
              <div className={panelState.open && panelState.maximized ? 'hidden' : 'flex shrink-0'}>
                {([0, 1] as const)
                  .filter((group) => group === 0 || groups.split)
                  .map((group) => (
                    <div
                      key={group}
                      className={`min-w-0 ${group === 1 ? 'flex-1 border-l border-(--c-292d36)' : ''}`}
                      style={group === 0 && groups.split ? { width: `${layout.splitRatio * 100}%` } : group === 0 ? { width: '100%' } : undefined}
                      onPointerDownCapture={() => tabs.focusGroup(group)}
                    >
                      <TabsBar
                        tabs={groups.tabsOf(group)}
                        present={presentTab}
                        activeTabId={groups.activeOf(group)}
                        focused={!groups.split || groups.focused === group}
                        onSelect={tabs.setActiveTabId}
                        onClose={(id) => void closeTab(id)}
                        onNewTab={() => {
                          // A new tab of the module whose tab is shown in this group.
                          tabs.focusGroup(group);
                          newTab(tabs.tabs.find((tab) => tab.id === groups.activeOf(group)));
                        }}
                        onMove={tabs.moveTabInGroup}
                        onReceive={(id, index) => tabs.moveTabToGroup(id, group, index)}
                        onDetach={(id, position) => void moveTabToNewWindow(id, position)}
                        onRename={(id, title) => {
                          const tab = tabs.tabs.find((item) => item.id === id);
                          if (tab) ownerOf(tab)?.renameTab?.(tab, title);
                        }}
                        onUnpin={(id) => tabs.setTabPinned(id, false)}
                        menuFor={tabMenu}
                        actions={
                          group === 1 ? (
                            <button
                              type="button"
                              onClick={tabs.unsplit}
                              title="Join editor groups"
                              className="mr-1 shrink-0 rounded p-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-white"
                            >
                              <X size={14} />
                            </button>
                          ) : !groups.split && activeTab ? (
                            <button
                              type="button"
                              onClick={() => splitTab(activeTab.id)}
                              title={`Split editor${key('splitEditor') ? ` (${key('splitEditor')})` : ''}`}
                              className="mr-1 shrink-0 rounded p-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-white"
                            >
                              <Columns2 size={15} />
                            </button>
                          ) : null
                        }
                      />
                    </div>
                  ))}
              </div>

              {/* Tabs stay mounted (editor history, viewer state): only their position changes with the split. */}
              <div
                ref={editorAreaRef}
                className={panelState.open && panelState.maximized ? 'hidden' : 'relative flex-1 min-h-0'}
                onDragOver={(event) => {
                  if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  const rect = event.currentTarget.getBoundingClientRect();
                  const ratio = (event.clientX - rect.left) / rect.width;
                  const target: Group = groups.split ? (ratio < layout.splitRatio ? 0 : 1) : ratio > 0.5 ? 1 : 0;
                  if (target !== splitDrop) setSplitDrop(target);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSplitDrop(null);
                }}
                onDrop={(event) => {
                  const id = event.dataTransfer.getData(TAB_DRAG_TYPE);
                  const target = splitDrop;
                  setSplitDrop(null);
                  if (!id || target === null) return;
                  event.preventDefault();
                  if (!groups.split && target === 0) return;
                  if (groups.split && groups.groupOf(id) === target) {
                    tabs.setActiveTabId(id);
                    return;
                  }
                  // Dropped on the right half without a split: the tab opens to the side.
                  if (!groups.split && groups.tabsOf(0).length === 1) splitTab(id);
                  else tabs.moveTabToGroup(id, target);
                }}
              >
                {tabs.shownTabs.length === 0 && (
                  <div className="flex h-full flex-col items-center justify-center gap-3 text-xs text-(--c-626b7a)">
                    <p>No open tabs in {currentModule.label}.</p>
                    <button type="button" onClick={() => newTab()} className="flex items-center gap-1 rounded-md border border-(--c-343a46) px-2.5 py-1 text-(--c-c4c9d2) hover:bg-(--c-252a34)">
                      <Plus size={12} />
                      New Tab
                    </button>
                  </div>
                )}
                {tabs.tabs.map((tab) => {
                  const group = groups.groupOf(tab.id);
                  const visible = visibleTabIds.has(tab.id);
                  return (
                    <div
                      key={tab.id}
                      className={visible ? 'absolute inset-y-0 overflow-hidden' : 'hidden'}
                      style={
                        visible
                          ? groups.split
                            ? group === 0
                              ? { left: 0, width: `${layout.splitRatio * 100}%` }
                              : { left: `${layout.splitRatio * 100}%`, right: 0, borderLeft: '1px solid var(--c-292d36)' }
                            : { left: 0, right: 0 }
                          : undefined
                      }
                      onPointerDownCapture={() => tabs.focusGroup(group)}
                      onFocusCapture={() => tabs.focusGroup(group)}
                    >
                      {ownerOf(tab)?.renderTab(tab)}
                    </div>
                  );
                })}

                {groups.split && (
                  <div className="absolute inset-y-0 z-10 flex" style={{ left: `${layout.splitRatio * 100}%` }}>
                    <ResizeHandle
                      orientation="vertical"
                      label="Resize editor groups"
                      onResize={(x) => {
                        const rect = editorAreaRef.current?.getBoundingClientRect();
                        if (rect && rect.width > 0) setLayout({ splitRatio: (x - rect.left) / rect.width });
                      }}
                      onStep={(delta) => {
                        const width = editorAreaRef.current?.getBoundingClientRect().width ?? 1000;
                        setLayout({ splitRatio: layout.splitRatio + delta / width });
                      }}
                      onReset={() => setLayout({ splitRatio: DEFAULT_LAYOUT.splitRatio })}
                    />
                  </div>
                )}

                {splitDrop !== null && (
                  <div
                    className="pointer-events-none absolute inset-y-0 z-20 border-2 border-blue-500/60 bg-blue-500/10"
                    style={
                      splitDrop === 0
                        ? { left: 0, width: groups.split ? `${layout.splitRatio * 100}%` : '50%' }
                        : { left: groups.split ? `${layout.splitRatio * 100}%` : '50%', right: 0 }
                    }
                  />
                )}
              </div>

              {panel && panelState.open && !panelState.maximized && (
                <ResizeHandle
                  orientation="horizontal"
                  label={`Resize ${panel.label}`}
                  onResize={(y) => {
                    const rect = mainRef.current?.getBoundingClientRect();
                    if (rect && rect.height > 0) setLayout({ panelRatio: (rect.bottom - y) / rect.height });
                  }}
                  onStep={(delta) => setLayout({ panelRatio: layout.panelRatio - delta / (mainRef.current?.clientHeight || 800) })}
                  onReset={() => setLayout({ panelRatio: DEFAULT_LAYOUT.panelRatio })}
                />
              )}
              {panel && panelState.mounted && (
                <section
                  ref={panelRef}
                  aria-label={panel.label}
                  className={panelState.open ? `min-h-0 border-t border-(--c-292d36) ${panelState.maximized ? 'flex-1' : 'shrink-0'}` : 'hidden'}
                  style={panelState.maximized ? undefined : { height: `${layout.panelRatio * 100}%` }}
                >
                  <panel.Component
                    settings={settings}
                    visible={panelState.open}
                    focusRequest={panelState.focusRequest}
                    request={panelState.request}
                    maximized={panelState.maximized}
                    onToggleMaximized={() => panelState.setMaximized((maximized) => !maximized)}
                    onHide={panelState.hide}
                    openSettings={shell.openSettings}
                  />
                </section>
              )}
            </main>
          </div>

          {/* Bottom status bar */}
          <footer className="h-7 shrink-0 flex items-center justify-between px-4 bg-(--c-171a21) border-t border-(--c-292d36) text-[10px] text-gray-500">
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5">
                <Circle size={8} className="text-emerald-500 fill-emerald-500" />
                Application Ready
              </span>
              <span>
                {APP_NAME} v{__APP_VERSION__}
              </span>
              {contributions.map((module, index) => module.statusBar?.left && <span key={index} className="contents">{module.statusBar.left}</span>)}
            </div>
            <div className="flex items-center gap-4">
              {settings.showMemoryUsage && <MemoryIndicator />}
              {contributions.map((module, index) => module.statusBar?.right && <span key={index} className="contents">{module.statusBar.right}</span>)}
              {import.meta.env.DEV && (
                <span className="flex items-center gap-1">
                  <Zap size={11} />
                  Development
                </span>
              )}
            </div>
          </footer>

          {contributions.map((module, index) => module.overlays && <span key={index} className="contents">{module.overlays}</span>)}

          {aboutOpen && (
            <AboutDialog updates={appUpdates} sections={modules.flatMap((module) => (module.About ? [module.About] : []))} onClose={() => setAboutOpen(false)} />
          )}

          {settingsOpen && (
            <SettingsDialog
              initialSection={settingsPage ?? undefined}
              settings={settings}
              module={settingsModule}
              shared={panel?.settingsSection ? [panel.settingsSection] : undefined}
              onClose={() => setSettingsOpen(false)}
              onSave={(next) => {
                updateSettings(next);
                setSettingsOpen(false);
              }}
            />
          )}

          <DialogHost />

          {passwordPrompts.length > 0 && (
            <PasswordPromptDialog
              key={passwordPrompts[0].connectionId}
              connectionName={passwordPrompts[0].connectionName}
              onSubmit={(password) => answerPasswordPrompt(password)}
              onCancel={() => answerPasswordPrompt(null)}
            />
          )}

          {quickOpen && quickOpenHost?.renderQuickOpen?.(quickOpen, paletteCommands, () => setQuickOpen(null))}
        </div>
      </ThemeContext.Provider>
    </SettingsContext.Provider>
  );
}
