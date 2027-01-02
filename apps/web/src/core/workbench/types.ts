import type { ComponentType, ReactNode } from 'react';

import type { AppSettings } from '../hooks/useSettings';
import type { MenuEntry } from '../lib/menu';
import type { CommandId } from '../lib/shortcuts';
import type { TabStore } from './useTabStore';

/**
 * The workbench is the window shell: title bar and menus, sidebar, tab groups,
 * status bar, Settings and About. Everything a tool does (databases today, an
 * HTTP client later) comes from a {@link WorkbenchModule}. Core code never
 * imports a module; `src/App.tsx` lists the modules and hands them to the shell.
 */

/** Fields every tab has. `kind` is owned by exactly one module. */
export interface BaseTab {
  kind: string;
  id: string;
  /** Pinned tabs stay at the left and are skipped by "Close Others / All". */
  pinned?: boolean;
}

/** How a tab kind is stored, restored and moved between windows. */
export interface TabKindDefinition<T extends BaseTab = BaseTab> {
  kind: T['kind'];
  /** Stored form of the tab (written to localStorage as JSON). */
  serialize(tab: T): Record<string, unknown> & { kind: string; id: string };
  /** The tab from its stored form; null drops it. */
  revive(stored: Record<string, unknown>): T | null;
  /** Why the tab cannot move to another window right now (null: it can). */
  detachBlocker?(tab: T): string | null;
  /** An untouched tab that is not worth taking back from a closed window. */
  isBlank?(tab: T): boolean;
  /** Releases what the tab holds when it closes (a running query, a session). */
  dispose?(tab: T): void;
}

/** Environment of the resource a tab works on (production, staging…). */
export interface TabEnvironment {
  label: string;
  short: string;
  color: string;
}

/** How the shell shows a tab in the tab bar, the title bar and Quick Open. */
export interface TabPresentation {
  /** Name on the tab. */
  label: string;
  /** Window title while the tab is active (defaults to `label`). */
  title?: string;
  tooltip: string;
  icon: ReactNode;
  /** Whether the user can rename the tab (double-click, F2, context menu). */
  renamable?: boolean;
  /** Small markers after the name (unsaved changes, open transaction). */
  markers?: ReactNode;
  environment?: TabEnvironment | null;
  readOnly?: boolean;
  /** The next item opened takes the place of this tab; its name is shown in italics. */
  preview?: boolean;
}

/** Shell state and actions a module may use. */
export interface ShellApi<T extends BaseTab = BaseTab> {
  settings: AppSettings;
  tabs: TabStore<T>;
  /** Tabs on screen: the active tab of each group. */
  visibleTabIds: ReadonlySet<string>;
  /** Shortcut of a command ('' in settings = none). */
  key(id: CommandId): string | undefined;
  sidebarOpen: boolean;
  setSidebarOpen(open: boolean): void;
  /** Opens the sidebar on the given module's panel (e.g. to reveal an item in it). */
  revealSidebar(moduleId: string): void;
  /** Opens the Settings window, on the page with this id if given. */
  openSettings(section?: string): void;
  /** Quick Open palette: null when closed; `scope` limits it to one resource. */
  quickOpen: QuickOpenState | null;
  setQuickOpen(state: QuickOpenState | null): void;
  /** Opens the panel at the bottom with a new terminal in a folder; undefined where there is no panel (extra windows). */
  openTerminal?(folder: string): void;
  /** Opens the panel on a terminal that is there; undefined where there is no panel. */
  showTerminal?(id: string): void;
}

export interface QuickOpenState {
  /** Text it opens with (">" lists commands). */
  query: string;
  scope?: string;
  /** The module whose palette it is; otherwise that of the selected sidebar panel, or else of the module with the default tab. */
  moduleId?: string;
}

/** A command of the command palette (built by the shell from the menus). */
export interface PaletteCommand {
  label: string;
  group: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}

/** Menu entries a module adds to the shell's menus. */
export interface ModuleMenus {
  /**
   * Top of the File menu (new, open, save…). The menu bar shows the entries
   * of the module whose sidebar panel is selected; shortcuts and the command
   * palette use those of every module.
   */
  file?: MenuEntry[];
  /** View menu, after "Sidebar": panels of the module. */
  viewPanels?: MenuEntry[];
  /** View menu, before the zoom entries: tools of the module. */
  viewTools?: MenuEntry[];
}

/** What a module puts in the window; returned by its `useWorkbench` hook on every render. */
export interface ModuleWorkbench<T extends BaseTab = BaseTab> {
  /** Whether the module owns tabs of this kind. */
  owns(tab: BaseTab): tab is T;
  presentTab(tab: T): TabPresentation;
  renderTab(tab: T): ReactNode;
  /** Context menu entries of the tab, before the shell's own (pin, split, close…). */
  tabMenu?(tab: T): MenuEntry[];
  /** Asks before the tab closes (unsaved changes, open transaction); false keeps it. */
  canCloseTab?(tab: T): Promise<boolean>;
  renameTab?(tab: T, title: string): void;
  /** "+" in the tab bar and "Split Right" on the only tab (`split`): opens a new tab, like `beside`. Null: the user is asked what to open. */
  newTab(beside?: T, split?: boolean): string | null;
  menus?: ModuleMenus;
  /**
   * Sidebar panel (the shell draws the panel and its resize handle). With more
   * than one module, an activity bar switches between the panels by `icon`.
   */
  sidebar?: { label: string; icon: ReactNode; content: ReactNode };
  statusBar?: { left?: ReactNode; right?: ReactNode };
  /** Dialogs and other overlays. */
  overlays?: ReactNode;
  /** Placeholder of the title bar search box. */
  searchPlaceholder?: string;
  /** Quick Open palette (the shell opens and closes it). That of the module with the default tab also lists the commands. */
  renderQuickOpen?(state: QuickOpenState, commands: PaletteCommand[], close: () => void): ReactNode;
  /** Tabs came back from a closed window. */
  onTabsAdopted?(): void;
}

/** A settings page contributed by a module. */
export interface SettingsSectionProps {
  draft: AppSettings;
  /** Changes the draft (saved with the dialog's Save button). */
  update: (patch: Partial<AppSettings> | ((previous: AppSettings) => Partial<AppSettings>)) => void;
}


export interface SettingsSection {
  id: string;
  label: string;
  icon: ReactNode;
  /**
   * The page fills the window and saves on its own (not with the window's
   * Save); it reports unsaved changes through `useUnsavedQuestion`.
   */
  fill?: boolean;
  Component: ComponentType<SettingsSectionProps>;
}

export type PanelRequest = { id: number } & ({ folder: string } | { terminalId: string });

export interface PanelProps {
  settings: AppSettings;
  visible: boolean;
  /** Changes when the panel should take the focus. */
  focusRequest: number;
  /** A folder to open a new terminal in, or a terminal to show; once for each `id`. */
  request: PanelRequest | null;
  maximized: boolean;
  onToggleMaximized(): void;
  /** Hides the panel; what is in it goes on. */
  onHide(): void;
  openSettings(section?: string): void;
}

/** A panel at the bottom of the window, next to the tabs of every module (the terminal). It stays mounted once it was opened. */
export interface WorkbenchPanel {
  label: string;
  Component: ComponentType<PanelProps>;
  /** Shown with the shared settings pages. */
  settingsSection?: SettingsSection;
}

/** A tool of the studio (databases, and later HTTP requests, …). */
export interface WorkbenchModule<T extends BaseTab = BaseTab> {
  id: string;
  label: string;
  tabKinds: Array<TabKindDefinition<T>>;
  /** The tab opened when none is left; `first`: the very first start. */
  createDefaultTab?(first: boolean): T;
  /** Settings pages, shown while the module's sidebar panel is selected. */
  settingsSections?: SettingsSection[];
  /** Section of the About window. */
  About?: ComponentType;
  useWorkbench(shell: ShellApi<T>): ModuleWorkbench<T>;
}
