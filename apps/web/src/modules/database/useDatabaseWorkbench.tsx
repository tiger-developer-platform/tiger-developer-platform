import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConnectionCollection,
  ConnectionProfile,
  DatabaseType,
  JdbcDatabaseType,
  DatabaseRoutine,
  DatabaseSchemaObject,
  SavedQuery,
} from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../core/api/client';
import { ArrowLeftRight, Cpu, Database, FolderPlus, History, LocateFixed, Plus, Search, Settings, X } from '../../core/icons';
import { isExtraWindow } from '../../core/lib/appWindow';
import { connectionSafety } from '../../core/lib/environments';
import { notifyDataChanged } from '../../core/lib/dataChanges';
import { stableComponent } from '../../core/lib/latestCallbacks';
import { openItem, useItemOpener, type NewMigration, type TableItem } from '../../core/lib/openItem';
import type { MenuEntry } from '../../core/lib/menu';
import type {
  ModuleWorkbench,
  ShellApi,
} from '../../core/workbench/types';
import type { TabStore } from '../../core/workbench/useTabStore';
import { attachToChat, useChatLink, type ChatSource } from '../../core/ai/chatLink';
import { decodeText, hasFiles } from '../../core/lib/textFile';
import { connectionsApi } from './api/connections';
import { queryAttachment, schemaToChat, tableToChat } from './lib/askAi';
import { queriesApi } from './api/queries';
import ActivityMonitorView from './components/ActivityMonitorView';
import ProgramCallView from './components/ProgramCallView';
import ChangePasswordDialog from './components/ChangePasswordDialog';
import CollectionDialog from '../../core/components/CollectionDialog';
import ColumnDesigner from './components/ColumnDesigner';
import ConnectionDialog, { type ConnectionConfig } from './components/ConnectionDialog';
import { ExportConnectionsDialog, ImportConnectionsDialog } from './components/ConnectionTransferDialog';
import ConnectionTree from './components/ConnectionTree';
import type { ExplorerReveal, SchemaFolder } from './components/DatabaseExplorer';
import DriversDialog from './components/DriversDialog';
import ErDiagramView from './components/ErDiagramView';
import ObjectDdlDialog, { type ObjectDdlRequest } from './components/ObjectDdlDialog';
import ParametersDialog from './components/ParametersDialog';
import QueriesPanel, { type QueriesPanelTab } from './components/QueriesPanel';
import QueryTabView from './components/QueryTabView';
import type { QuickOpenAction } from './components/QuickOpen';
import RunConfirmDialog, { type RunConfirmRequest } from './components/RunConfirmDialog';
import SaveQueryDialog from './components/SaveQueryDialog';
import SchemaCompareView from './components/SchemaCompareView';
import TableTabView from './components/TableTabView';
import TransactionPromptDialog, { type TransactionChoice } from './components/TransactionPromptDialog';
import { useCompletion } from './hooks/useCompletion';
import { useConnections } from './hooks/useConnections';
import { useDatabaseTabs } from './hooks/useDatabaseTabs';
import { useDrivers } from './hooks/useDrivers';
import { schemaKey, useExplorer } from './hooks/useExplorer';
import { useOpenConnections } from './hooks/useOpenConnections';
import { supportsActivity } from './lib/activity';
import { matchesConnection } from './lib/connectionDisplay';
import { setCursorPosition } from './lib/cursorPosition';
import CursorStatus from './components/CursorStatus';
import DatabaseQuickOpen from './components/DatabaseQuickOpen';
import { databases, isMongo, qualifiedName, quoteIdentifier, selectFirstRows } from './lib/databases';
import { mongoFindCommand } from './lib/mongo';
import type { ParameterValue, QueryParameter } from '@tiger-developer-platform/http-engine/queryParameters';
import {
  readRecentKeys,
  rememberRecentKey,
  type QuickOpenItem,
} from './lib/quickOpen';
import {
  directoryOf,
  lastScriptDirectory,
  pickSqlFile,
  readSqlFile,
  rememberScriptDirectory,
  saveSqlFile,
  sqlFileName,
  type SqlFile,
} from './lib/sqlFile';
import { withSuggestion } from './lib/sqlSuggestion';
import { resolveTableReference, type TableReference } from './lib/tableReference';
import { presentDatabaseTab } from './tabPresentation';
import {
  hasPendingTransaction,
  isDatabaseTab,
  isDirty,
  type QueryTab,
  type TableTab,
  type WorkspaceTab,
} from './tabs';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';

type ConnectionDialogState =
  | { mode: 'create'; collectionId?: string | null }
  | { mode: 'edit'; connection: ConnectionProfile }
  | null;

type CollectionDialogState =
  /** moveConnectionId: once created, this connection is moved into the new collection. */
  | { mode: 'create'; moveConnectionId?: string }
  | { mode: 'edit'; collection: ConnectionCollection }
  | null;

// The window re-renders often (every keystroke changes the workspace). Tabs,
// including hidden ones, and the connection tree re-render only when their own
// data changes.
const QueryTabPane = stableComponent(QueryTabView);
const SchemaComparePane = stableComponent(SchemaCompareView);
const ActivityMonitorPane = stableComponent(ActivityMonitorView);
const ProgramCallPane = stableComponent(ProgramCallView);
const ErDiagramPane = stableComponent(ErDiagramView);
const TableTabPane = stableComponent(TableTabView);
const ConnectionTreePane = stableComponent(ConnectionTree);

/**
 * The database tool in the window: connection explorer, query/table/ER/
 * comparison/activity tabs, the dialogs and menu entries that go with them.
 */
/** Migrations are another module's. */
const newMigration = (item: NewMigration) => openItem('migration:new', JSON.stringify(item));

export function useDatabaseWorkbench(shell: ShellApi<WorkspaceTab>): ModuleWorkbench<WorkspaceTab> {
  const { settings, key, quickOpen, setQuickOpen, visibleTabIds } = shell;
  // The store may hold other modules' tabs: this module only acts on its own (isDatabaseTab).
  const store = shell.tabs as TabStore<WorkspaceTab>;
  const connections = useConnections();
  const jdbcDrivers = useDrivers();
  const explorer = useExplorer();
  const openConnections = useOpenConnections();
  /** Disconnected connections whose Activity Monitor must not poll (and reconnect). */
  const [pausedMonitors, setPausedMonitors] = useState<ReadonlySet<string>>(() => new Set());
  const setMonitorPaused = useCallback((connectionId: string, paused: boolean) => {
    setPausedMonitors((previous) => {
      if (previous.has(connectionId) === paused) return previous;
      const next = new Set(previous);
      if (paused) next.add(connectionId);
      else next.delete(connectionId);
      return next;
    });
  }, []);
  // Parameterized query: values are requested in a dialog.
  const [parameterPrompt, setParameterPrompt] = useState<{
    parameters: QueryParameter[];
    databaseType: DatabaseType | null;
    resolve: (values: Record<string, ParameterValue> | null) => void;
  } | null>(null);

  // Confirmation for risky statements / data changes (with the affected row count).
  const [runConfirm, setRunConfirm] = useState<
    (RunConfirmRequest & { resolve: (confirmed: boolean) => void }) | null
  >(null);

  const databaseTabs = useDatabaseTabs(store, settings, {
    promptParameters: (parameters, databaseType) =>
      new Promise((resolve) => setParameterPrompt({ parameters, databaseType, resolve })),
    confirmRun: (request) => new Promise((resolve) => setRunConfirm({ ...request, resolve })),
    databaseTypeOf: (id) => connections.connections.find((item) => item.id === id)?.type ?? null,
    environmentOf: (id) =>
      connectionSafety(connections.connections.find((item) => item.id === id)).info,
    supportsTransactions: (id) => {
      const type = connections.connections.find((item) => item.id === id)?.type;
      return type ? databases[type].supports.transactions : true;
    },
  });
  const workspace = { ...store, ...databaseTabs };
  const { openQueryTab } = databaseTabs;

  // ---------------------------------------------------------------------------
  // Manual transaction: prompt for uncommitted changes
  // ---------------------------------------------------------------------------

  const [txPrompt, setTxPrompt] = useState<{ tabId: string; action: string } | null>(null);
  const txPromptResolve = useRef<((proceed: boolean) => void) | null>(null);

  /**
   * If the tab has pending changes, asks to commit, roll back or cancel.
   * true: the operation may continue (changes were committed or rolled back).
   */
  const settlePendingTransaction = (tabId: string, action: string): Promise<boolean> => {
    const tab = workspace.tabs.find((item) => item.id === tabId);
    if (!tab || !hasPendingTransaction(tab)) return Promise.resolve(true);

    txPromptResolve.current?.(false);
    setTxPrompt({ tabId, action });
    return new Promise((resolve) => {
      txPromptResolve.current = resolve;
    });
  };

  const handleTxChoice = async (choice: TransactionChoice) => {
    if (!txPrompt) return;
    const resolve = txPromptResolve.current;
    const proceed =
      choice !== 'cancel' && (await workspace.finishTransaction(txPrompt.tabId, choice));
    txPromptResolve.current = null;
    setTxPrompt(null);
    resolve?.(proceed);
  };

  const anyPendingTransaction = workspace.tabs.some(hasPendingTransaction);

  // Warn when the window/page closes with uncommitted changes.
  // (In Electron the main process shows the prompt via will-prevent-unload.)
  // Extra windows do not ask: their tabs (and open transactions) move back to the main window.
  useEffect(() => {
    if (!anyPendingTransaction || isExtraWindow) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [anyPendingTransaction]);

  // Editing a connection makes the service roll back open sessions: refresh the state.
  const { refreshTransactions } = workspace;
  useEffect(() => {
    refreshTransactions();
  }, [connections.connections, refreshTransactions]);

  const [quickOpenRecent, setQuickOpenRecent] = useState<string[]>(readRecentKeys);
  const [quickOpenSaved, setQuickOpenSaved] = useState<SavedQuery[]>([]);
  const [explorerReveal, setExplorerReveal] = useState<ExplorerReveal | null>(null);
  /** Connection list export (with the connections preselected) or import. */
  const [connectionTransfer, setConnectionTransfer] = useState<
    { mode: 'export'; ids: string[] } | { mode: 'import' } | null
  >(null);
  const [search, setSearch] = useState('');
  /** Explorer scope: every connection, or only those with an open pool. */
  const [connectionScope, setConnectionScope] = useState<'all' | 'open'>('all');
  const [connectionDialog, setConnectionDialog] =
    useState<ConnectionDialogState>(null);
  const [queriesPanel, setQueriesPanel] = useState<QueriesPanelTab | null>(
    null,
  );
  /** Drivers section; with initialDbType, opens the new driver form for that type. */
  const [driversDialog, setDriversDialog] = useState<{ initialDbType?: JdbcDatabaseType } | null>(
    null,
  );
  const [collectionDialog, setCollectionDialog] =
    useState<CollectionDialogState>(null);
  const [saveDialogTabId, setSaveDialogTabId] = useState<string | null>(null);
  const [passwordConnection, setPasswordConnection] = useState<ConnectionProfile | null>(null);
  const [objectDdl, setObjectDdl] = useState<ObjectDdlRequest | null>(null);
  const [tableDesigner, setTableDesigner] = useState<{
    connectionId: string;
    schema: string;
  } | null>(null);

  // The active tab may belong to another module; this module only looks at its own.
  const activeTab = workspace.tabs.find(
    (tab) => tab.id === workspace.activeTabId && isDatabaseTab(tab),
  );
  const activeConnectionId = activeTab?.connectionId ?? null;
  const activeTableKey =
    activeTab?.kind === 'table'
      ? JSON.stringify([activeTab.connectionId, activeTab.schema, activeTab.table])
      : null;
  /** Table of the active tab, highlighted in the tree (stable while it does not change). */
  const activeTable = useMemo(() => {
    if (!activeTableKey) return null;
    const [connectionId, schema, table] = JSON.parse(activeTableKey) as [string, string, string];
    return { connectionId, schema, table };
  }, [activeTableKey]);
  const activeConnection = connections.connections.find(
    (item) => item.id === activeConnectionId,
  );

  // Quick Open indexes every database connected in this session (open pool or expanded in the explorer).
  const indexedConnectionIds = useMemo(
    () =>
      quickOpen
        ? [
            ...new Set([
              ...openConnections.open,
              ...explorer.expandedConnections,
              ...(quickOpen.scope ? [quickOpen.scope] : []),
            ]),
          ].filter((id) =>
            connections.connections.some((connection) => connection.id === id),
          )
        : [],
    [quickOpen, openConnections.open, explorer.expandedConnections, connections.connections],
  );
  const { completion, completionPending, invalidateCompletion } = useCompletion([
    ...(activeTab?.kind === 'query' ? [activeTab.connectionId] : []),
    ...indexedConnectionIds,
  ]);

  // ---------------------------------------------------------------------------
  // Connections
  // ---------------------------------------------------------------------------

  const handleConnectionSave = async (config: ConnectionConfig) => {
    try {
      if (connectionDialog?.mode === 'edit') {
        await connections.updateConnection(connectionDialog.connection.id, config);
        invalidateCompletion(connectionDialog.connection.id);
      } else {
        const created = await connections.createConnection(config);

        // Attach the new connection to the active query tab if it has none.
        if (activeTab?.kind === 'query' && !activeTab.connectionId) {
          workspace.changeConnection(activeTab.id, created.id);
        }
      }

      setConnectionDialog(null);
    } catch (error) {
      connections.setError(errorMessage(error, 'The connection could not be saved.'));
    }
  };

  /** Clones the connection, then opens the copy in the connection dialog. */
  const handleConnectionClone = async (connection: ConnectionProfile) => {
    try {
      const copy = await connections.cloneConnection(connection.id);
      setConnectionDialog({ mode: 'edit', connection: copy });
    } catch (error) {
      connections.setError(errorMessage(error, 'The connection could not be cloned.'));
    }
  };

  const handleConnectionDelete = async (connection: ConnectionProfile) => {
    if (
      !(await confirmDialog({
        message: `Delete the connection "${connection.name}"?`,
        confirmLabel: 'Delete',
        danger: true,
      }))
    ) {
      return;
    }

    try {
      await connections.removeConnection(connection.id);
      workspace.handleConnectionRemoved(connection.id);
    } catch (error) {
      connections.setError(errorMessage(error, 'The connection could not be deleted.'));
    }
  };

  // ---------------------------------------------------------------------------
  // Collections
  // ---------------------------------------------------------------------------

  const handleCollectionSave = async (value: { name: string; color: string | null }) => {
    if (collectionDialog?.mode === 'edit') {
      await connections.updateCollection(collectionDialog.collection.id, value);
    } else {
      const created = await connections.createCollection(value);

      if (collectionDialog?.moveConnectionId) {
        await handleMoveConnection(collectionDialog.moveConnectionId, created.id);
      }
    }

    setCollectionDialog(null);
  };

  const handleCollectionDelete = async (collection: ConnectionCollection) => {
    const count = connections.connections.filter(
      (item) => item.collection_id === collection.id,
    ).length;

    if (
      !(await confirmDialog({
        message:
          count > 0
            ? `Delete the "${collection.name}" collection?\n\nIts ${count} connection(s) will be kept and moved to Ungrouped.`
            : `Delete the "${collection.name}" collection?`,
        confirmLabel: 'Delete',
        danger: true,
      }))
    ) {
      return;
    }

    try {
      await connections.removeCollection(collection.id);
    } catch (error) {
      connections.setError(errorMessage(error, 'The collection could not be deleted.'));
    }
  };

  const handleMoveConnection = async (connectionId: string, collectionId: string | null) => {
    try {
      await connections.moveConnection(connectionId, collectionId);
    } catch (error) {
      connections.setError(errorMessage(error, 'The connection could not be moved.'));
    }
  };

  /**
   * Asks before ending work in progress on the connection: running queries
   * are cancelled and uncommitted manual transactions are rolled back.
   */
  const confirmConnectionClose = async (connection: ConnectionProfile, action: string) => {
    const tabs = workspace.tabs.filter(
      (tab) => tab.kind === 'query' && tab.connectionId === connection.id,
    );
    const running = tabs.filter((tab) => tab.kind === 'query' && tab.running).length;
    const pending = tabs.filter((tab) => tab.kind === 'query' && tab.tx?.pending).length;
    if (running === 0 && pending === 0) return true;

    const details = [
      running > 0 ? `${running} running query tab(s) will be cancelled.` : '',
      pending > 0 ? `${pending} tab(s) with uncommitted changes will be rolled back.` : '',
    ].filter(Boolean);

    return confirmDialog({ message: `${action} "${connection.name}"?\n\n${details.join('\n')}`, confirmLabel: action, danger: true });
  };

  /**
   * Syncs client state after the connection was closed. Cached metadata is
   * kept: reloading it would open the connection again.
   */
  const afterConnectionClosed = (connectionId: string) => {
    workspace.refreshTransactions(connectionId);
    void openConnections.refresh();
  };

  const handleDisconnect = async (connection: ConnectionProfile) => {
    if (!(await confirmConnectionClose(connection, 'Disconnect'))) return;

    // Stop polling before the pools close so nothing reopens the connection.
    setMonitorPaused(connection.id, true);
    try {
      await connectionsApi.disconnect(connection.id);
      explorer.collapseConnection(connection.id);
      connections.clearTestStatus(connection.id);
    } catch (error) {
      connections.setError(errorMessage(error, 'The connection could not be closed.'));
    } finally {
      afterConnectionClosed(connection.id);
    }
  };

  const handleReconnect = async (connection: ConnectionProfile) => {
    if (!(await confirmConnectionClose(connection, 'Reconnect'))) return;

    await connections.testConnection(connection.id, true);
    setMonitorPaused(connection.id, false);
    afterConnectionClosed(connection.id);
    invalidateCompletion(connection.id);
    if (explorer.expandedConnections.has(connection.id)) {
      void explorer.refreshConnection(connection.id);
    }
  };

  const handleExplorerRefresh = (connectionId: string) => {
    void explorer.refreshConnection(connectionId);
    invalidateCompletion(connectionId);
  };

  // ---------------------------------------------------------------------------
  // Queries
  // ---------------------------------------------------------------------------

  const newQueryTab = useCallback(
    (connectionId?: string | null, sql = '') =>
      openQueryTab({
        connectionId: connectionId ?? activeConnectionId,
        sql,
      }),
    [openQueryTab, activeConnectionId],
  );

  // ---------------------------------------------------------------------------
  // SQL files
  // ---------------------------------------------------------------------------

  /**
   * Loads a file into the editor: into the active query tab if it is empty,
   * otherwise into a new tab named after the file.
   */
  const openSqlFile = async (file?: File | null) => {
    // Desktop: the file is remembered, so Save writes back to it.
    const files = window.desktopAPI?.files;
    if (files) {
      const filePath = file ? files.pathFor(file) : null;
      if (!file || filePath) {
        try {
          const opened = filePath
            ? await files.read(filePath)
            : await files.open({ directory: lastScriptDirectory() });
          if (opened) openDesktopFile(opened);
        } catch (error) {
          void alertDialog(errorMessage(error, 'The file could not be opened.'));
        }
        return;
      }
    }

    const picked = file ?? (await pickSqlFile());
    if (!picked) return;

    let loaded: SqlFile;
    try {
      loaded = await readSqlFile(picked);
    } catch (error) {
      void alertDialog(error instanceof Error ? error.message : 'The file could not be opened.');
      return;
    }

    const notice = loaded.encoding.startsWith('UTF-8')
      ? null
      : `${loaded.name} was read as ${loaded.encoding}.`;
    const current = activeTab?.kind === 'query' ? activeTab : null;
    if (current && !current.sql.trim() && !current.savedQueryId && !current.running) {
      workspace.updateQueryTab(current.id, { sql: loaded.text, title: loaded.name, notice });
    } else {
      const id = workspace.openQueryTab({
        connectionId: current?.connectionId ?? activeConnectionId,
        schema: current?.connectionId ? current.schema : null,
        sql: loaded.text,
        title: loaded.name,
      });
      if (notice) workspace.updateQueryTab(id, { notice });
    }
  };

  /** Opens a script read from disk: into the active tab if it is an empty scratch tab, else a new tab. */
  const openDesktopFile = (opened: DesktopSqlFile) => {
    const decoded = decodeText(opened.bytes);
    rememberScriptDirectory(opened.filePath);
    const notice = decoded.encoding.startsWith('UTF-8')
      ? null
      : `${opened.name} was read as ${decoded.encoding}; saving writes it as UTF-8.`;
    const current = activeTab?.kind === 'query' ? activeTab : null;
    const alreadyOpen = workspace.tabs.some(
      (tab) => tab.kind === 'query' && tab.filePath?.toLowerCase() === opened.filePath.toLowerCase(),
    );
    const file = {
      filePath: opened.filePath,
      name: opened.name,
      text: decoded.text,
      bom: decoded.encoding === 'UTF-8 (BOM)',
    };
    if (!alreadyOpen && current && !current.sql.trim() && !current.savedQueryId && !current.filePath && !current.running) {
      workspace.updateQueryTab(current.id, {
        sql: file.text,
        savedSql: file.text,
        title: file.name,
        filePath: file.filePath,
        fileBom: file.bom,
        notice,
      });
      return;
    }
    const id = workspace.openFileTab({ ...file, connectionId: current?.connectionId ?? activeConnectionId });
    if (notice && !alreadyOpen) workspace.updateQueryTab(id, { notice });
  };

  /**
   * Save as a script file. Desktop: the system dialog (opening in the tab's or
   * the last used folder), and the tab is linked to the file. Browser: download.
   */
  const saveTabAs = async (tab: QueryTab) => {
    const files = window.desktopAPI?.files;
    if (!files) {
      void saveSqlFile(sqlFileName(tab.title), tab.sql);
      return;
    }
    try {
      const saved = await files.saveAs({
        suggestedName: tab.filePath ? (tab.filePath.split(/[\\/]/).pop() ?? tab.title) : sqlFileName(tab.title),
        text: tab.sql,
        directory: tab.filePath ? directoryOf(tab.filePath) : lastScriptDirectory(),
        bom: tab.fileBom,
      });
      if (!saved) return;
      rememberScriptDirectory(saved.filePath);
      workspace.updateQueryTab(tab.id, {
        filePath: saved.filePath,
        title: saved.name,
        savedSql: tab.sql,
        savedQueryId: null,
        notice: null,
      });
    } catch (error) {
      void alertDialog(errorMessage(error, 'The file could not be saved.'));
    }
  };

  /**
   * Save (Ctrl+S): back to the tab's file or saved query; a new tab is saved
   * as a file on the desktop and as a saved query in the browser.
   */
  const saveTab = async (tab: QueryTab) => {
    const files = window.desktopAPI?.files;
    if (tab.filePath && files) {
      try {
        await files.save({ filePath: tab.filePath, text: tab.sql, bom: tab.fileBom });
        workspace.updateQueryTab(tab.id, { savedSql: tab.sql, notice: null });
      } catch (error) {
        void alertDialog(errorMessage(error, 'The file could not be saved.'));
        await saveTabAs(tab);
      }
      return;
    }
    if (tab.savedQueryId || !files) {
      await saveQuery(tab);
      return;
    }
    await saveTabAs(tab);
  };

  /** Renames a tab; a script file is renamed on disk and a saved query in the library. */
  const renameTab = async (id: string, title: string) => {
    const tab = workspace.tabs.find((item) => item.id === id);
    const name = title.trim();
    if (tab?.kind !== 'query' || !name) return;
    if (tab.filePath && window.desktopAPI?.files) {
      try {
        const renamed = await window.desktopAPI.files.rename({ filePath: tab.filePath, name });
        workspace.updateQueryTab(id, { filePath: renamed.filePath, title: renamed.name });
      } catch (error) {
        void alertDialog(errorMessage(error, 'The file could not be renamed.'));
      }
      return;
    }
    if (tab.savedQueryId) {
      try {
        await queriesApi.updateSavedQuery(tab.savedQueryId, { name });
      } catch (error) {
        void alertDialog(errorMessage(error, 'The saved query could not be renamed.'));
        return;
      }
    }
    workspace.renameTab(id, name);
  };

  // AI chat: what it can attach, and the SQL of its answers.
  // The migration module shows the connections too.
  useEffect(() => notifyDataChanged('database:connections'), [connections.connections]);
  useItemOpener('database:table', (id) => {
    const { connectionId, schema, table } = JSON.parse(id) as TableItem;
    workspace.openTableTab(connectionId, schema, table, 'table', 'data');
  });

  const connectionOf = (id: string | null) => connections.connections.find((item) => item.id === id) ?? null;
  const chatSources = (): ChatSource[] => {
    const queries = workspace.tabs.filter((tab) => tab.kind === 'query' && tab.sql.trim() !== '') as QueryTab[];
    const tables = workspace.tabs.filter((tab) => tab.kind === 'table') as TableTab[];
    // Schemas opened in the explorer or used by a tab.
    const schemas = connections.connections.flatMap((connection) =>
      (explorer.schemas[connection.id] ?? [])
        .filter(({ name }) => explorer.tables[schemaKey(connection.id, name)] || [...queries, ...tables].some((tab) => tab.connectionId === connection.id && tab.schema === name))
        .map(({ name }) => ({ connection, schema: name })),
    );
    return [
      ...queries.map((tab): ChatSource => ({ group: 'Query', label: tab.title, load: async () => queryAttachment(tab, connectionOf(tab.connectionId)) })),
      ...tables.flatMap((tab): ChatSource[] => {
        const connection = connectionOf(tab.connectionId);
        return connection ? [{ group: 'Table Structure', label: tab.table, load: () => tableToChat(connection, tab.schema, { name: tab.table, type: tab.tableType }) }] : [];
      }),
      ...schemas.map(({ connection, schema }): ChatSource => ({ group: 'Schema', label: `${connection.name} › ${schema}`, load: () => schemaToChat(connection, schema) })),
    ];
  };
  useChatLink({
    sources: chatSources,
    showChanges: (sql, tabId) => {
      const tab = workspace.tabs.find((item): item is QueryTab => item.kind === 'query' && item.id === tabId);
      if (!tab) return false;
      // With a review still open, the new suggestion takes its place.
      const suggestion = withSuggestion(tab.sql, sql, connectionOf(tab.connectionId)?.type);
      workspace.setActiveTabId(tab.id);
      if (suggestion === tab.sql) void alertDialog('The query already has these changes.');
      else workspace.updateQueryTab(tab.id, { suggestion });
      return true;
    },
    openSql: ({ sql, connectionId, schema }) => {
      const connection = connectionOf(connectionId);
      workspace.openQueryTab({ sql, connectionId: connection?.id ?? activeConnectionId, schema: connection ? schema : null });
    },
  });

  const tabMenu = (tab: WorkspaceTab): MenuEntry[] => {
    const files = window.desktopAPI?.files;
    const query = tab.kind === 'query' ? tab : null;
    const filePath = query?.filePath ?? null;
    return [
      ...(query
        ? ([
            { label: 'Save', shortcut: key('saveQuery'), onSelect: () => void saveTab(query) },
            { label: files ? 'Save As…' : 'Save to File…', shortcut: key('saveFileAs'), onSelect: () => void saveTabAs(query) },
            { label: 'Save to Saved Queries…', onSelect: () => setSaveDialogTabId(query.id) },
            { label: 'Duplicate Tab', onSelect: () => workspace.duplicateTab(query.id) },
            { label: 'Add to AI Chat', disabled: !query.sql.trim(), onSelect: () => attachToChat(queryAttachment(query, connectionOf(query.connectionId))) },
          ] satisfies MenuEntry[])
        : []),
      ...(filePath && files
        ? ([
            { label: 'Copy File Path', onSelect: () => void navigator.clipboard?.writeText(filePath) },
            { label: 'Show in Folder', onSelect: () => void files.reveal(filePath) },
          ] satisfies MenuEntry[])
        : []),
    ];
  };

  // Files dropped on the window (outside the editor) open in a new tab.
  const openSqlFileRef = useRef(openSqlFile);
  useEffect(() => {
    openSqlFileRef.current = openSqlFile;
  });
  useEffect(() => {
    const onDragOver = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      const file = event.dataTransfer?.files[0];
      if (file) void openSqlFileRef.current(file);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  /**
   * Opens a table name Ctrl/Cmd+clicked in the query editor in a table tab, as
   * if clicked in the explorer. Returns a message for the editor if not found.
   */
  const openTableFromEditor = async (
    tab: QueryTab,
    reference: TableReference,
  ): Promise<string | null> => {
    const connectionId = tab.connectionId;
    if (!connectionId) return 'Select a connection to open tables.';

    const label = reference.schema ? `${reference.schema}.${reference.name}` : reference.name;

    try {
      const resolved = await resolveTableReference(reference, {
        loadSchemas: async () =>
          (await connectionsApi.getSchemas(connectionId)).schemas.map((schema) => schema.name),
        loadTables: async (schema) =>
          (await connectionsApi.getTables(connectionId, schema)).tables,
        defaultSchemas: [tab.schema, completion[connectionId]?.defaultSchema],
        knownTables: completion[connectionId]?.schemas,
      });

      if (!resolved) return `Table "${label}" was not found.`;

      workspace.openTableTab(connectionId, resolved.schema, resolved.table, resolved.type);
      return null;
    } catch (error) {
      return errorMessage(error, `Table "${label}" could not be opened.`);
    }
  };

  const saveQuery = async (tab: QueryTab) => {
    if (!tab.savedQueryId) {
      setSaveDialogTabId(tab.id);
      return;
    }

    try {
      const saved = await queriesApi.updateSavedQuery(tab.savedQueryId, {
        sql: tab.sql,
        connectionId: tab.connectionId,
      });

      workspace.updateQueryTab(tab.id, { savedSql: saved.sql });
    } catch {
      // The saved query may have been deleted; ask to save it as new.
      workspace.updateQueryTab(tab.id, { savedQueryId: null, savedSql: null });
      setSaveDialogTabId(tab.id);
    }
  };

  const saveQueryAs = async (name: string) => {
    const tab = workspace.tabs.find(
      (item): item is QueryTab =>
        item.id === saveDialogTabId && item.kind === 'query',
    );

    if (!tab) return;

    const saved = await queriesApi.createSavedQuery({
      name,
      sql: tab.sql,
      connectionId: tab.connectionId,
    });

    workspace.updateQueryTab(tab.id, {
      title: saved.name,
      savedQueryId: saved.id,
      savedSql: saved.sql,
      // The tab now follows the saved query, not a script file.
      filePath: null,
    });

    setSaveDialogTabId(null);
  };

  /** Asks before a tab with an open transaction or unsaved edits closes. */
  const canCloseTab = async (tab: WorkspaceTab) => {
    if (!(await settlePendingTransaction(tab.id, 'closing the tab'))) return false;
    if (tab.kind !== 'query' || !isDirty(tab)) return true;
    return confirmDialog({
      message: `"${tab.title}" has unsaved changes. Close it anyway?\n\nThe changes are lost.`,
      confirmLabel: "Don't save",
      danger: true,
    });
  };

  const openSaved = (saved: SavedQuery) => {
    workspace.openSavedQuery(saved);
    setQueriesPanel(null);
  };

  const openSql = (sql: string, connectionId: string | null) => {
    workspace.openQueryTab({ sql, connectionId });
    setQueriesPanel(null);
  };

  /** Opens a function/procedure definition in a new query tab. */
  const openRoutine = async (
    connectionId: string,
    schema: string,
    routine: DatabaseRoutine,
  ) => {
    try {
      const { definition } = await connectionsApi.getRoutineDefinition(
        connectionId,
        schema,
        routine,
      );
      workspace.openQueryTab({ title: `${routine.name}.sql`, sql: definition, connectionId });
    } catch (error) {
      connections.setError(errorMessage(error, 'Routine definition could not be loaded.'));
    }
  };

  /** Opens a sequence/trigger/synonym definition in a new query tab. */
  const openObject = async (connectionId: string, schema: string, object: DatabaseSchemaObject) => {
    try {
      const { definition } = await connectionsApi.getObjectDefinition(connectionId, schema, object);
      workspace.openQueryTab({ title: `${object.name}.sql`, sql: definition, connectionId });
    } catch (error) {
      connections.setError(errorMessage(error, `The ${object.type} definition could not be loaded.`));
    }
  };

  const needle = search.trim().toLowerCase();
  // A search matching a collection name shows all of its connections.
  const filteredConnections = useMemo(() => {
    const matchingCollections = new Set(
      connections.collections
        .filter((item) => needle && item.name.toLowerCase().includes(needle))
        .map((item) => item.id),
    );
    return connections.connections.filter(
      (item) =>
        matchesConnection(item, needle, matchingCollections) &&
        (connectionScope === 'all' || openConnections.open.has(item.id)),
    );
  }, [connections.collections, connections.connections, needle, connectionScope, openConnections.open]);
  const openConnectionCount = connections.connections.filter((item) => openConnections.open.has(item.id)).length;

  const menus = {
    file: [
          { label: 'New Query', shortcut: key('newQuery'), global: true, onSelect: () => newQueryTab() },
          {
            label: 'New Connection…',
            shortcut: key('newConnection'),
            global: true,
            onSelect: () => setConnectionDialog({ mode: 'create' }),
          },
          {
            label: 'New Collection…',
            shortcut: key('newCollection'),
            global: true,
            onSelect: () => setCollectionDialog({ mode: 'create' }),
          },
          { label: 'Drivers…', onSelect: () => setDriversDialog({}) },
          { separator: true },
          { label: 'Import Connections…', onSelect: () => setConnectionTransfer({ mode: 'import' }) },
          {
            label: 'Export Connections…',
            disabled: connections.connections.length === 0,
            onSelect: () => setConnectionTransfer({ mode: 'export', ids: [] }),
          },
          { separator: true },
          {
            label: 'Open SQL File…',
            shortcut: key('openFile'),
            global: true,
            onSelect: () => void openSqlFile(),
          },
          { separator: true },
          {
            label: 'Save',
            shortcut: key('saveQuery'),
            disabled: activeTab?.kind !== 'query',
            onSelect: () => {
              if (activeTab?.kind === 'query') void saveTab(activeTab);
            },
          },
          {
            label: window.desktopAPI?.files ? 'Save As…' : 'Save SQL to File…',
            shortcut: key('saveFileAs'),
            global: true,
            disabled: activeTab?.kind !== 'query',
            onSelect: () => {
              if (activeTab?.kind === 'query') void saveTabAs(activeTab);
            },
          },
          {
            label: 'Save to Saved Queries…',
            disabled: activeTab?.kind !== 'query',
            onSelect: () => {
              if (activeTab?.kind === 'query') setSaveDialogTabId(activeTab.id);
            },
          },
    ] satisfies MenuEntry[],
    viewPanels: [
          {
            label: 'Query History & Saved',
            shortcut: key('queryHistory'),
            global: true,
            onSelect: () => setQueriesPanel('history'),
          },
    ] satisfies MenuEntry[],
    viewTools: [
          { label: 'Compare Schemas', onSelect: () => workspace.openCompareTab() },
          { label: 'Data Migration…', onSelect: () => newMigration({}) },
          {
            label: 'Activity Monitor',
            disabled: !activeConnectionId || !supportsActivity(activeConnection?.type),
            onSelect: () => {
              if (activeConnectionId) workspace.openActivityTab(activeConnectionId);
            },
          },
    ] satisfies MenuEntry[],
  };

  // Table lists tell tables from views (the column list does not); loaded for small databases only.
  const { loadTables } = explorer;
  const typeRequests = useRef(new Set<string>());
  useEffect(() => {
    if (!quickOpen) return;
    for (const connectionId of indexedConnectionIds) {
      const schemas = Object.keys(completion[connectionId]?.schemas ?? {});
      if (schemas.length > 20) continue;
      for (const schema of schemas) {
        const key = schemaKey(connectionId, schema);
        // Each schema once per session (loadTables itself skips loaded ones; this skips in-flight ones).
        if (typeRequests.current.has(key)) continue;
        typeRequests.current.add(key);
        void loadTables(connectionId, schema);
      }
    }
  }, [quickOpen, indexedConnectionIds, completion, loadTables]);

  // Saved queries are searched too; they are read when the palette opens.
  useEffect(() => {
    if (!quickOpen) return;
    let cancelled = false;
    queriesApi
      .savedQueries()
      .then((saved) => {
        if (!cancelled) setQuickOpenSaved(saved);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [quickOpen]);

  const connectionById = (id: string | null) =>
    id ? connections.connections.find((connection) => connection.id === id) : undefined;

  /** Real type of a table found through the column list (table or view). */
  const resolveTableType = async (connectionId: string, schema: string, table: string): Promise<'table' | 'view'> => {
    const known = explorer.tables[schemaKey(connectionId, schema)]?.find((item) => item.name === table);
    if (known) return known.type;
    try {
      const { tables } = await connectionsApi.getTables(connectionId, schema);
      return tables.find((item) => item.name === table)?.type ?? 'table';
    } catch {
      return 'table';
    }
  };

  const quickOpenTable = (item: QuickOpenItem) =>
    item.kind === 'column' || (item.kind === 'object' && item.object?.table) ? (item.kind === 'column' ? item.parents[0] : item.object!.table!) : item.name;

  const revealInExplorer = async (item: QuickOpenItem) => {
    const connectionId = item.connectionId;
    if (!connectionId) return;
    const connection = connectionById(connectionId);
    const schema = item.kind === 'connection' ? undefined : item.kind === 'schema' ? item.name : item.parents.at(-1);
    let folder: SchemaFolder | undefined;
    let name: string | undefined;
    if (item.kind === 'table' || item.kind === 'view' || item.kind === 'column') {
      name = quickOpenTable(item);
      folder = (item.typeUnknown || item.kind === 'column' ? await resolveTableType(connectionId, schema!, name) : item.kind) === 'view' ? 'views' : 'tables';
    } else if (item.kind === 'routine') {
      folder = item.subtype === 'procedure' ? 'procedures' : 'functions';
      name = item.name;
    } else if (item.kind === 'object' && item.object) {
      folder = ({ index: 'indexes', sequence: 'sequences', trigger: 'triggers', synonym: 'synonyms' } as const)[item.object.type];
      name = item.name;
    }
    shell.revealSidebar('database');
    // The connection list filter would hide it.
    if (connection && search && !connection.name.toLowerCase().includes(search.trim().toLowerCase())) setSearch('');
    const supportsRoutines = item.kind === 'routine' || Boolean(explorer.routines[schemaKey(connectionId, schema ?? '')]);
    explorer.expandTo(connectionId, schema, supportsRoutines);
    setExplorerReveal({ connectionId, schema, folder, name, nonce: Date.now() });
  };

  /** Shows the active tab's table or view (else its connection) in the explorer. */
  const revealActiveTab = () => {
    if (!activeTab) return;
    const connection = connectionById(activeTab.connectionId);
    if (!connection) return;
    if (search && !connection.name.toLowerCase().includes(search.trim().toLowerCase())) setSearch('');
    if (connectionScope === 'open' && !openConnections.open.has(connection.id)) setConnectionScope('all');
    if (activeTab.kind === 'table') {
      explorer.expandTo(connection.id, activeTab.schema);
      setExplorerReveal({
        connectionId: connection.id,
        schema: activeTab.schema,
        folder: activeTab.tableType === 'view' ? 'views' : 'tables',
        name: activeTab.table,
        nonce: Date.now(),
      });
    } else {
      setExplorerReveal({ connectionId: connection.id, nonce: Date.now() });
    }
  };

  const runQuickOpenAction = async (item: QuickOpenItem, action: QuickOpenAction) => {
    setQuickOpen(null);
    setQuickOpenRecent(rememberRecentKey(item.key));
    const connectionId = item.connectionId;
    const type = connectionById(connectionId)?.type;
    const schema = item.parents.at(-1) ?? '';

    if (action === 'reveal') return revealInExplorer(item);
    if (action === 'copy') {
      const text =
        item.kind === 'column' || item.kind === 'schema' || item.kind === 'connection'
          ? item.name
          : qualifiedName(type, schema, item.name);
      void navigator.clipboard?.writeText(text);
      return;
    }

    switch (item.kind) {
      case 'tab':
        workspace.setActiveTabId(item.key.slice('tab:'.length));
        return;
      case 'command':
        item.run?.();
        return;
      case 'saved':
        if (item.saved) openSaved(item.saved);
        return;
      case 'connection':
        if (connectionId) newQueryTab(connectionId);
        return;
      case 'schema':
        if (!connectionId) return;
        if (action === 'er') workspace.openErTab(connectionId, item.name);
        else if (action === 'query') workspace.openQueryTab({ connectionId, schema: item.name, sql: '' });
        else void revealInExplorer(item);
        return;
      case 'routine':
        if (connectionId && item.routine) void openRoutine(connectionId, schema, item.routine);
        return;
      case 'object':
        if (!connectionId || !item.object) return;
        if (action === 'structure' && item.object.table) {
          const tableType = await resolveTableType(connectionId, schema, item.object.table);
          workspace.openTableTab(connectionId, schema, item.object.table, tableType, 'structure');
        } else void openObject(connectionId, schema, item.object);
        return;
      case 'table':
      case 'view':
      case 'column': {
        if (!connectionId) return;
        const table = quickOpenTable(item);
        if (action === 'query') {
          const sql = isMongo(type)
            ? mongoFindCommand(table)
            : item.kind === 'column'
              ? selectFirstRows(type, schema, table).replace('*', quoteIdentifier(type, item.name))
              : selectFirstRows(type, schema, table);
          workspace.openQueryTab({ connectionId, schema, sql });
          return;
        }
        const tableType = item.kind === 'view' ? 'view' : item.typeUnknown || item.kind === 'column'
          ? await resolveTableType(connectionId, schema, table)
          : 'table';
        workspace.openTableTab(connectionId, schema, table, tableType, action === 'structure' ? 'structure' : undefined);
        return;
      }
    }
  };

  const saveDialogTab = workspace.tabs.find(
    (item): item is QueryTab =>
      item.id === saveDialogTabId && item.kind === 'query',
  );

  return {
    owns: (tab): tab is WorkspaceTab => isDatabaseTab(tab),
    presentTab: (tab) =>
      presentDatabaseTab(tab, connectionSafety(connections.connections.find((item) => item.id === tab.connectionId))),
    renderTab: (tab) =>
tab.kind === 'query' ? (
                    <QueryTabPane
                      tab={tab}
                      connections={connections.connections}
                      completion={
                        tab.connectionId ? (completion[tab.connectionId] ?? null) : null
                      }
                      schemas={
                        tab.connectionId ? explorer.schemas[tab.connectionId] : undefined
                      }
                      schemasLoading={
                        tab.connectionId ? Boolean(explorer.loading[tab.connectionId]) : false
                      }
                      onLoadSchemas={() => {
                        if (tab.connectionId) void explorer.loadSchemas(tab.connectionId);
                      }}
                      onChange={(patch) => workspace.updateQueryTab(tab.id, patch)}
                      onRun={(sql, offset) => void workspace.runQuery(tab.id, sql, offset)}
                      onExplain={(sql) => void workspace.explainQuery(tab.id, sql)}
                      onCancel={() => void workspace.cancelQuery(tab.id)}
                      onSave={() => void saveTab(tab)}
                      onCursorChange={(position) => {
                        if (tab.id === workspace.activeTabId) setCursorPosition(position);
                      }}
                      onOpenTable={(reference) => openTableFromEditor(tab, reference)}
                      onOpenRelated={(schema, table, filters) => {
                        if (tab.connectionId) {
                          workspace.openTableTab(tab.connectionId, schema, table, 'table', 'data', filters);
                        }
                      }}
                      onConnectionChange={(connectionId) => {
                        void settlePendingTransaction(tab.id, 'changing the connection').then(
                          (proceed) => {
                            if (proceed) workspace.changeConnection(tab.id, connectionId);
                          },
                        );
                      }}
                      onManualCommitChange={(manual) => {
                        void (manual
                          ? Promise.resolve(true)
                          : settlePendingTransaction(tab.id, 'switching to auto-commit')
                        ).then((proceed) => {
                          if (proceed) workspace.setManualCommit(tab.id, manual);
                        });
                      }}
                      onCommit={() => void workspace.finishTransaction(tab.id, 'commit')}
                      onRollback={() => void workspace.finishTransaction(tab.id, 'rollback')}
                    />
                  ) : tab.kind === 'compare' ? (
                    <SchemaComparePane
                      tab={tab}
                      connections={connections.connections}
                      onChange={(patch) => workspace.updateTab(tab.id, patch)}
                      onOpenScript={(connectionId, sql) => newQueryTab(connectionId, sql)}
                      onOpenTable={workspace.openTableTab}
                    />
                  ) : tab.kind === 'activity' ? (
                    <ActivityMonitorPane
                      connectionId={tab.connectionId}
                      connection={connections.connections.find((item) => item.id === tab.connectionId)}
                      active={visibleTabIds.has(tab.id)}
                      paused={pausedMonitors.has(tab.connectionId)}
                      onResume={() => setMonitorPaused(tab.connectionId, false)}
                      onOpenSql={(sql) => newQueryTab(tab.connectionId, sql)}
                    />
                  ) : tab.kind === 'program' ? (
                    <ProgramCallPane
                      tab={tab}
                      connection={connections.connections.find((item) => item.id === tab.connectionId)}
                      onChange={(patch) => workspace.updateTab(tab.id, patch)}
                    />
                  ) : tab.kind === 'er' ? (
                    <ErDiagramPane
                      connectionId={tab.connectionId}
                      schema={tab.schema}
                      connection={connections.connections.find(
                        (item) => item.id === tab.connectionId,
                      )}
                      onOpenTable={(table, type) =>
                        workspace.openTableTab(tab.connectionId, tab.schema, table, type)
                      }
                    />
                  ) : (
                    <TableTabPane
                      tab={tab}
                      connection={connections.connections.find(
                        (item) => item.id === tab.connectionId,
                      )}
                      defaultPageSize={settings.pageSize}
                      onViewChange={(view) => workspace.updateTab(tab.id, { view })}
                      onQueryTable={(sql) =>
                        workspace.openQueryTab({
                          connectionId: tab.connectionId,
                          sql,
                          // A MongoDB command names only the collection: its database is the tab's schema.
                          ...(connections.connections.find((item) => item.id === tab.connectionId)?.type ===
                            'mongodb' && { schema: tab.schema }),
                        })
                      }
                      onOpenRelated={(schema, table, filters) =>
                        workspace.openTableTab(tab.connectionId, schema, table, 'table', 'data', filters)
                      }
                    />
                  ),
    tabMenu,
    canCloseTab,
    renameTab: (tab, title) => void renameTab(tab.id, title),
    newTab: (beside) =>
      beside
        ? workspace.openQueryTab({
            connectionId: beside.connectionId,
            ...(beside.kind === 'query' ? { schema: beside.schema } : {}),
          })
        : newQueryTab(),
    menus,
    sidebar: {
      label: 'Database Explorer',
      icon: <Database size={19} />,
      content: (
        <>
            <div className="px-3 pt-3 pb-2 space-y-2">
              <div className="flex items-center justify-between pl-1">
                <span className="text-[11px] font-semibold uppercase tracking-widest text-(--c-858d9b)">
                  Explorer
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    className="p-1.5 rounded-md hover:bg-(--c-292e39) text-gray-400 disabled:opacity-40 disabled:hover:bg-transparent"
                    title={activeConnection ? 'Select the opened table or connection' : 'The opened tab has no database connection'}
                    aria-label="Select the opened table or connection"
                    disabled={!activeConnection}
                    onClick={revealActiveTab}
                  >
                    <LocateFixed size={15} />
                  </button>
                  <button
                    type="button"
                    className="p-1.5 rounded-md hover:bg-(--c-292e39) text-gray-400"
                    title="New collection"
                    onClick={() => setCollectionDialog({ mode: 'create' })}
                  >
                    <FolderPlus size={15} />
                  </button>
                  <button
                    type="button"
                    className="flex items-center gap-1 rounded-md bg-blue-500/15 px-2 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-500/25"
                    title="Add connection"
                    onClick={() => setConnectionDialog({ mode: 'create' })}
                  >
                    <Plus size={13} />
                    New
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 px-2.5 h-8 rounded-lg border border-(--c-2b303b) bg-(--c-111318) focus-within:border-blue-500/70">
                <Search size={13} className="shrink-0 text-gray-500" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') setSearch('');
                  }}
                  placeholder="Name, host, database…"
                  aria-label="Search connections"
                  className="w-full min-w-0 bg-transparent outline-none text-xs text-gray-200 placeholder:text-gray-600"
                />
                {search && (
                  <button
                    type="button"
                    title="Clear search (Esc)"
                    onClick={() => setSearch('')}
                    className="shrink-0 rounded p-0.5 text-gray-500 hover:text-gray-200"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>

              <div role="radiogroup" aria-label="Show connections" className="flex items-center gap-1">
                {([
                  ['all', 'All', connections.connections.length],
                  ['open', 'Connected', openConnectionCount],
                ] as const).map(([scope, label, count]) => (
                  <button
                    key={scope}
                    type="button"
                    role="radio"
                    aria-checked={connectionScope === scope}
                    onClick={() => setConnectionScope(scope)}
                    className={`flex h-[22px] items-center gap-1.5 rounded-full border px-2.5 text-[10.5px] transition-colors ${
                      connectionScope === scope
                        ? 'border-blue-500/40 bg-blue-500/15 text-blue-300'
                        : 'border-(--c-2b303b) text-(--c-9ca3af) hover:text-gray-200'
                    }`}
                  >
                    {scope === 'open' && (
                      <span className={`size-1.5 rounded-full ${count > 0 ? 'bg-emerald-400' : 'bg-(--c-4b5563)'}`} />
                    )}
                    {label}
                    <span className="tabular-nums text-[9.5px] opacity-70">{count}</span>
                  </button>
                ))}
                {needle && (
                  <span className="ml-auto text-[10px] text-(--c-626b7a)">
                    {filteredConnections.length} found
                  </span>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-2">
              {connections.error && (
                <p className="mx-1 mb-2 rounded bg-red-500/10 px-2 py-1.5 text-[11px] text-red-400">
                  {connections.error}
                </p>
              )}

              <ConnectionTreePane
                collections={connections.collections}
                connections={filteredConnections}
                searching={needle.length > 0 || connectionScope === 'open'}
                onAddConnection={(collectionId) =>
                  setConnectionDialog({ mode: 'create', collectionId })
                }
                onEditCollection={(collection) =>
                  setCollectionDialog({ mode: 'edit', collection })
                }
                onDeleteCollection={(collection) =>
                  void handleCollectionDelete(collection)
                }
                onMoveConnection={(connectionId, collectionId) =>
                  void handleMoveConnection(connectionId, collectionId)
                }
                onReorderCollections={(ids) => void connections.reorderCollections(ids)}
                onNewCollectionFor={(connectionId) =>
                  setCollectionDialog({ mode: 'create', moveConnectionId: connectionId })
                }
                explorer={explorer}
                testStatuses={connections.testStatuses}
                openConnections={openConnections.open}
                activeConnectionId={activeConnectionId}
                activeTable={activeTable}
                onNewQuery={(connectionId) => newQueryTab(connectionId)}
                onEdit={(connection) =>
                  setConnectionDialog({ mode: 'edit', connection })
                }
                onClone={(connection) => void handleConnectionClone(connection)}
                onChangePassword={setPasswordConnection}
                onDelete={(connection) => void handleConnectionDelete(connection)}
                onTest={(connectionId) => {
                  void connections
                    .testConnection(connectionId)
                    .then(() => openConnections.refresh());
                }}
                onDisconnect={(connection) => void handleDisconnect(connection)}
                onReconnect={(connection) => void handleReconnect(connection)}
                onRefresh={handleExplorerRefresh}
                onSchemaRefresh={invalidateCompletion}
                onFind={(connectionId) => {
                  // Schemas are listed even before the database is opened in the explorer.
                  void explorer.loadSchemas(connectionId);
                  setQuickOpen({ query: '', scope: connectionId });
                }}
                onOpenTable={workspace.openTableTab}
                onOpenErDiagram={workspace.openErTab}
                onAskAi={(connection, schema, table) =>
                  void (table ? tableToChat(connection, schema, table) : schemaToChat(connection, schema)).then(attachToChat, (error: unknown) =>
                    alertDialog(errorMessage(error, 'The structure could not be loaded.')),
                  )
                }
                onCompareSchema={(connectionId, schema) => workspace.openCompareTab({ connectionId, schema })}
                onMigrate={(connectionId, schema, table) => newMigration({ connectionId, schema, table })}
                onOpenActivity={workspace.openActivityTab}
                onCallProgram={workspace.openProgramTab}
                onOpenQuery={(connectionId, schema, sql) => workspace.openQueryTab({ connectionId, schema, sql })}
                onCreateTable={(connectionId, schema) =>
                  setTableDesigner({ connectionId, schema })
                }
                onOpenRoutine={(connectionId, schema, routine) =>
                  void openRoutine(connectionId, schema, routine)
                }
                onOpenObject={(connectionId, schema, object) =>
                  void openObject(connectionId, schema, object)
                }
                onObjectAction={setObjectDdl}
                reveal={explorerReveal}
                onExportConnections={(ids) => setConnectionTransfer({ mode: 'export', ids })}
                onExportCollection={(collectionId) =>
                  setConnectionTransfer({
                    mode: 'export',
                    ids: connections.connections
                      .filter((connection) => connection.collection_id === collectionId)
                      .map((connection) => connection.id),
                  })
                }
              />

              {connections.loading && (
                <p className="text-xs text-gray-500 text-center py-6">
                  Loading connections...
                </p>
              )}

              {!connections.loading && filteredConnections.length === 0 && (
                <p className="text-xs text-gray-500 text-center py-6">
                  {connectionScope === 'open' && !needle ? 'No open connections' : 'No connections found'}
                </p>
              )}
            </div>

            <div className="grid grid-cols-4 gap-1 border-t border-(--c-292d36) p-1.5">
              {([
                [History, 'History', 'Query history & saved queries', () => setQueriesPanel('history')],
                [ArrowLeftRight, 'Migration', 'Copy data from one database to another', () => newMigration({})],
                [Cpu, 'Drivers', 'JDBC drivers', () => setDriversDialog({})],
                [Settings, 'Settings', 'Settings', () => shell.openSettings()],
              ] as const).map(([Icon, label, title, onClick]) => (
                <button
                  key={label}
                  type="button"
                  title={title}
                  onClick={onClick}
                  className="flex flex-col items-center gap-0.5 rounded-md py-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200"
                >
                  <Icon size={15} />
                  <span className="text-[10px]">{label}</span>
                </button>
              ))}
            </div>
        </>
      ),
    },
    // Only while one of this module's tabs is active.
    statusBar: activeTab && {
      left: activeConnection && (
        <span>
          {activeConnection.name} · {activeConnection.type}
        </span>
      ),
      right: (
        <>
          <span>Limit {settings.maxRows.toLocaleString()} rows</span>
          {activeTab?.kind === 'query' && <CursorStatus />}
        </>
      ),
    },
    overlays: (
      <>
      {connectionDialog && (
        <ConnectionDialog
          initialConfig={
            connectionDialog.mode === 'edit'
              ? connectionDialog.connection
              : undefined
          }
          collections={connections.collections}
          drivers={jdbcDrivers.drivers}
          onManageDrivers={(type) =>
            setDriversDialog({
              // If there is no driver for this type, open the new driver form directly.
              ...(!jdbcDrivers.drivers.some((driver) => driver.db_type === type) && {
                initialDbType: type,
              }),
            })
          }
          defaultCollectionId={
            connectionDialog.mode === 'create' ? (connectionDialog.collectionId ?? null) : null
          }
          onClose={() => setConnectionDialog(null)}
          onSave={(config) => void handleConnectionSave(config)}
        />
      )}

      {driversDialog && (
        <DriversDialog
          drivers={jdbcDrivers.drivers}
          initialDbType={driversDialog.initialDbType}
          onClose={() => setDriversDialog(null)}
          onChanged={async () => {
            await Promise.all([jdbcDrivers.reload(), connections.reloadConnections()]);
          }}
        />
      )}

      {collectionDialog && (
        <CollectionDialog
          noun="connections"
          mode={collectionDialog.mode}
          initialName={
            collectionDialog.mode === 'edit' ? collectionDialog.collection.name : ''
          }
          initialColor={
            collectionDialog.mode === 'edit' ? collectionDialog.collection.color : null
          }
          onClose={() => setCollectionDialog(null)}
          onSave={handleCollectionSave}
        />
      )}


      {queriesPanel && (
        <QueriesPanel
          initialTab={queriesPanel}
          connections={connections.connections}
          activeConnectionId={activeConnectionId}
          onClose={() => setQueriesPanel(null)}
          onOpenSql={openSql}
          onOpenSaved={openSaved}
        />
      )}

      {passwordConnection && (
        <ChangePasswordDialog
          connection={passwordConnection}
          onClose={() => setPasswordConnection(null)}
        />
      )}

      {tableDesigner && (() => {
        const target = connections.connections.find(
          (item) => item.id === tableDesigner.connectionId,
        );

        return target ? (
          <ColumnDesigner
            mode="create-table"
            databaseType={target.type}
            schema={tableDesigner.schema}
            onClose={() => setTableDesigner(null)}
            onGenerate={(sql) => {
              setTableDesigner(null);
              workspace.openQueryTab({ sql, connectionId: target.id });
            }}
          />
        ) : null;
      })()}

      {connectionTransfer?.mode === 'export' && (
        <ExportConnectionsDialog
          connections={connections.connections}
          collections={connections.collections}
          drivers={jdbcDrivers.drivers}
          initialSelection={connectionTransfer.ids}
          onClose={() => setConnectionTransfer(null)}
        />
      )}

      {connectionTransfer?.mode === 'import' && (
        <ImportConnectionsDialog
          connections={connections.connections}
          collections={connections.collections}
          drivers={jdbcDrivers.drivers}
          createCollection={connections.createCollection}
          createConnection={connections.createConnection}
          onClose={() => setConnectionTransfer(null)}
        />
      )}


      {objectDdl && (() => {
        const target = connections.connections.find((item) => item.id === objectDdl.connectionId);
        if (!target) return null;
        const key = schemaKey(objectDdl.connectionId, objectDdl.schema);
        const tables = (explorer.tables[key] ?? [])
          .filter((table) => table.type === 'table')
          .map((table) => table.name);
        return (
          <ObjectDdlDialog
            key={`${objectDdl.kind}:${key}`}
            request={objectDdl}
            connection={target}
            tables={tables}
            existingObjects={explorer.objects[key] ?? null}
            onClose={() => setObjectDdl(null)}
            onOpenInEditor={(sql) => {
              setObjectDdl(null);
              workspace.openQueryTab({ sql, connectionId: target.id, schema: objectDdl.schema });
            }}
            onDone={() => void explorer.loadObjects(objectDdl.connectionId, objectDdl.schema, true)}
          />
        );
      })()}

      {saveDialogTab && (
        <SaveQueryDialog
          initialName={saveDialogTab.title.replace(/\.sql$/, '')}
          onClose={() => setSaveDialogTabId(null)}
          onSave={saveQueryAs}
        />
      )}

      {runConfirm && (
        <RunConfirmDialog
          statements={runConfirm.statements}
          environment={runConfirm.environment}
          countRows={runConfirm.countRows}
          onConfirm={() => {
            runConfirm.resolve(true);
            setRunConfirm(null);
          }}
          onCancel={() => {
            runConfirm.resolve(false);
            setRunConfirm(null);
          }}
        />
      )}

      {parameterPrompt && (
        <ParametersDialog
          parameters={parameterPrompt.parameters}
          databaseType={parameterPrompt.databaseType}
          onSubmit={(values) => {
            parameterPrompt.resolve(values);
            setParameterPrompt(null);
          }}
          onCancel={() => {
            parameterPrompt.resolve(null);
            setParameterPrompt(null);
          }}
        />
      )}

      {txPrompt &&
        (() => {
          const tab = workspace.tabs.find(
            (item): item is QueryTab => item.id === txPrompt.tabId && item.kind === 'query',
          );
          return (
            <TransactionPromptDialog
              title={tab?.title ?? 'Query'}
              action={txPrompt.action}
              writeCount={tab?.tx?.writeCount ?? 0}
              pendingSince={tab?.tx?.pendingSince ?? null}
              busy={Boolean(tab?.txBusy)}
              onChoose={(choice) => void handleTxChoice(choice)}
            />
          );
        })()}
      </>
    ),
    searchPlaceholder: 'Search tables, columns, queries…',
    renderQuickOpen: (state, commands, close) => (
      <DatabaseQuickOpen
        state={state}
        commands={commands}
        connections={connections.connections}
        completion={completion}
        completionPending={completionPending}
        explorer={explorer}
        tabs={workspace.tabs.filter(isDatabaseTab)}
        saved={quickOpenSaved}
        recent={quickOpenRecent}
        indexedConnectionIds={indexedConnectionIds}
        activeConnectionId={activeConnectionId}
        onAction={(item, action) => void runQuickOpenAction(item, action)}
        onClose={close}
      />
    ),
    onTabsAdopted: refreshTransactions,
  };
}
