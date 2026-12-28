import type {
  ExecuteQueryResponse,
  ExplainResponse,
  TableFilter,
  TransactionState,
} from '@tiger-developer-platform/contracts';

import type { TabKindDefinition } from '../../core/workbench/types';
import { connectionsApi } from './api/connections';
import { queriesApi } from './api/queries';
import type { EditorErrorRange } from './components/SqlEditor';
import type { StatementMarks } from './lib/scriptRun';
import type { OutputMessage } from './lib/serverOutput';

export type ResultPanel = 'results' | 'messages' | 'output' | 'plan';

export interface QueryTab {
  kind: 'query';
  id: string;
  title: string;
  connectionId: string | null;
  /**
   * Default schema: when set, unqualified table names are resolved in this schema.
   * null: the connection's own default.
   */
  schema: string | null;
  sql: string;
  /** SQL with the changes an AI answer suggests, waiting for the user's review (memory only). */
  suggestion: string | null;
  /** Saved query id, if opened from or saved as a saved query. */
  savedQueryId: string | null;
  /** Saved SQL; the tab counts as modified when `sql` differs. */
  savedSql: string | null;
  running: boolean;
  queryId: string | null;
  /** Last executed SQL (for Refresh). */
  lastRunSql: string | null;
  result: ExecuteQueryResponse | null;
  error: string | null;
  notice: string | null;
  /** Server output of the last run (notices, PRINT, DBMS_OUTPUT, warnings). */
  output: OutputMessage[];
  panel: ResultPanel;
  explaining: boolean;
  plan: ExplainResponse | null;
  planError: string | null;
  /** Position of the last error in the editor (if reported by the database). */
  errorRange: EditorErrorRange | null;
  /** Statement states of the last run (editor gutter). */
  statementMarks: StatementMarks | null;
  /** Progress of a script running statement by statement. */
  progress: { done: number; total: number; failed: number } | null;
  /** Manual commit: queries run in a dedicated session and are not persisted until committed. */
  manualCommit: boolean;
  /** Service-side session id of manual mode (created on the first run). */
  txSessionId: string | null;
  /** Last known state of the session. */
  tx: TransactionState | null;
  /** Commit / rollback in progress. */
  txBusy: boolean;
  /** Script file on disk the tab was opened from or saved to (desktop app). */
  filePath: string | null;
  /** The file started with a UTF-8 BOM; it is kept when saving. */
  fileBom: boolean;
  /** Pinned tabs stay at the left and are skipped by "Close Others / All". */
  pinned?: boolean;
}

/** Fields every non-query tab may carry. */
interface TabExtras {
  pinned?: boolean;
}

/** Whether the tab may have uncommitted changes. */
export function hasPendingTransaction(tab: WorkspaceTab): boolean {
  return tab.kind === 'query' && tab.manualCommit && Boolean(tab.tx?.open && tab.tx.pending);
}

export interface TableTab {
  kind: 'table';
  id: string;
  connectionId: string;
  schema: string;
  table: string;
  tableType: 'table' | 'view';
  view: 'structure' | 'data' | 'ddl';
  /** Initial filter of tabs opened through a foreign key. */
  filters?: TableFilter[];
  pinned?: boolean;
}

export interface ErTab extends TabExtras {
  kind: 'er';
  id: string;
  connectionId: string;
  schema: string;
}

export interface SchemaRef {
  connectionId: string;
  schema: string;
}

/** Schema comparison (source → target). */
export interface CompareTab extends TabExtras {
  kind: 'compare';
  id: string;
  /** Target connection: the tab takes this connection's environment color. */
  connectionId: string | null;
  source: SchemaRef | null;
  target: SchemaRef | null;
}

/** Data migration (source → target). */
export interface MigrationTab extends TabExtras {
  kind: 'migration';
  id: string;
  /** Target connection: the tab takes this connection's environment color. */
  connectionId: string | null;
  source: SchemaRef | null;
  target: SchemaRef | null;
  /** Source tables selected when the tab was opened. */
  tables: string[];
  /** The run shown; null while a migration is prepared. */
  runId: string | null;
}

/** Activity Monitor: sessions and locks in the connection's database. */
export interface ActivityTab extends TabExtras {
  kind: 'activity';
  id: string;
  connectionId: string;
}

export type WorkspaceTab = QueryTab | TableTab | ErTab | CompareTab | MigrationTab | ActivityTab;

export const newId = () => crypto.randomUUID();

export function createQueryTab(
  init: Partial<QueryTab> & { title: string },
): QueryTab {
  return {
    kind: 'query',
    id: newId(),
    connectionId: null,
    schema: null,
    sql: '',
    suggestion: null,
    savedQueryId: null,
    savedSql: null,
    running: false,
    queryId: null,
    lastRunSql: null,
    result: null,
    error: null,
    notice: null,
    output: [],
    panel: 'results',
    explaining: false,
    plan: null,
    planError: null,
    errorRange: null,
    statementMarks: null,
    progress: null,
    manualCommit: false,
    txSessionId: null,
    tx: null,
    txBusy: false,
    filePath: null,
    fileBom: false,
    ...init,
  };
}


/**
 * Size limit for SQL written to localStorage. Large scripts opened from files
 * must not exceed the quota and break saving the whole workspace; they are
 * not kept across sessions.
 */
const MAX_PERSISTED_SQL = 1_000_000;
export const persistableSql = (sql: string) => (sql.length > MAX_PERSISTED_SQL ? '' : sql);

export function nextQueryTitle(tabs: WorkspaceTab[]): string {
  const used = new Set(
    tabs.filter((tab) => tab.kind === 'query').map((tab) => tab.title),
  );

  for (let index = 1; ; index++) {
    const title = `query-${index}.sql`;
    if (!used.has(title)) return title;
  }
}

/** Saved query or script file with edits not yet saved (new scratch tabs are never "dirty"). */
export function isDirty(tab: QueryTab): boolean {
  return (tab.savedQueryId !== null || tab.filePath !== null) && tab.sql !== tab.savedSql;
}

/** Whether the tab is one of this module's. */
export function isDatabaseTab(tab: { kind: string }): tab is WorkspaceTab {
  return DATABASE_TAB_KINDS.has(tab.kind);
}

const DATABASE_TAB_KINDS = new Set(['query', 'table', 'er', 'compare', 'migration', 'activity']);

/** Object tabs are stored as they are. */
const plainKind = <T extends ErTab | CompareTab | MigrationTab | ActivityTab>(kind: T['kind']): TabKindDefinition<T> => ({
  kind,
  serialize: (tab) => ({ ...tab }),
  revive: (stored) => ({ ...stored }) as unknown as T,
});

/** How each database tab is stored, restored, moved to another window and closed. */
export const databaseTabKinds: Array<TabKindDefinition<WorkspaceTab>> = [
  {
    kind: 'query',
    serialize: (tab) => {
      const query = tab as QueryTab;
      return {
        kind: 'query',
        id: query.id,
        title: query.title,
        connectionId: query.connectionId,
        schema: query.schema,
        sql: persistableSql(query.sql),
        savedQueryId: query.savedQueryId,
        savedSql: query.savedSql,
        // To reattach to the open session after a reload.
        manualCommit: query.manualCommit,
        txSessionId: query.txSessionId,
        ...(query.filePath ? { filePath: query.filePath, fileBom: query.fileBom } : {}),
        ...(query.pinned ? { pinned: true } : {}),
      };
    },
    revive: (stored) => {
      const tab = stored as Partial<QueryTab> & { title?: unknown };
      return createQueryTab({
        ...(tab as Partial<QueryTab>),
        title: typeof tab.title === 'string' ? tab.title : 'query.sql',
        manualCommit: tab.manualCommit === true,
        txSessionId: typeof tab.txSessionId === 'string' ? tab.txSessionId : null,
        filePath: typeof tab.filePath === 'string' ? tab.filePath : null,
        fileBom: tab.fileBom === true,
        pinned: tab.pinned === true,
      });
    },
    detachBlocker: (tab) => {
      const query = tab as QueryTab;
      if (query.running || query.explaining || query.txBusy) {
        return 'Wait for the query to finish before moving the tab to another window.';
      }
      if (persistableSql(query.sql) !== query.sql) {
        return 'This script is too large to move to another window. Save it to a file and open it there.';
      }
      return null;
    },
    // Empty new query tabs (a window's starting tab) are not worth bringing back.
    isBlank: (tab) => {
      const query = tab as QueryTab;
      return !query.sql.trim() && !query.filePath && !query.savedQueryId && !query.txSessionId;
    },
    dispose: (tab) => {
      const query = tab as QueryTab;
      if (query.running && query.queryId) {
        void queriesApi.cancel(query.queryId).catch(() => undefined);
      }
      // The open transaction session is closed (rolled back if uncommitted).
      if (query.connectionId && query.txSessionId) {
        void connectionsApi.endTransaction(query.connectionId, query.txSessionId).catch(() => undefined);
      }
    },
  },
  {
    kind: 'table',
    serialize: (tab) => {
      const table = tab as TableTab;
      return {
        kind: 'table',
        id: table.id,
        connectionId: table.connectionId,
        schema: table.schema,
        table: table.table,
        tableType: table.tableType,
        view: table.view,
        ...(table.filters?.length ? { filters: table.filters } : {}),
        ...(table.pinned ? { pinned: true } : {}),
      };
    },
    revive: (stored) => ({ ...stored }) as unknown as TableTab,
  },
  plainKind<ErTab>('er') as TabKindDefinition<WorkspaceTab>,
  plainKind<CompareTab>('compare') as TabKindDefinition<WorkspaceTab>,
  plainKind<MigrationTab>('migration') as TabKindDefinition<WorkspaceTab>,
  plainKind<ActivityTab>('activity') as TabKindDefinition<WorkspaceTab>,
];
