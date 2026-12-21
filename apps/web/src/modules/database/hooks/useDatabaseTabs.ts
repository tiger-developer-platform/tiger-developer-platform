import { useCallback, useLayoutEffect, useRef } from 'react';
import type {
  DatabaseType,
  SavedQuery,
  TableFilter,
} from '@tiger-developer-platform/contracts';

import { ApiError, errorMessage } from '../../../core/api/client';
import type { AppSettings } from '../../../core/hooks/useSettings';
import { ENVIRONMENTS, type EnvironmentInfo } from '../../../core/lib/environments';
import { pinnedFirst } from '../../../core/lib/tabOrder';
import type { TabStore } from '../../../core/workbench/useTabStore';
import { connectionsApi } from '../api/connections';
import { queriesApi } from '../api/queries';
import type { RunConfirmRequest } from '../components/RunConfirmDialog';
import { locateError } from '../lib/errorLocation';
import {
  findParameters,
  substituteParameters,
  type ParameterValue,
  type QueryParameter,
} from '@tiger-developer-platform/http-engine/queryParameters';
import { ScriptProgress, type StatementMarks } from '../lib/scriptRun';
import { errorOutput, panelAfterRun } from '../lib/serverOutput';
import { reviewStatements, type StatementReview } from '../lib/sqlSafety';
import { splitStatements } from '../lib/sqlStatements';
import type { EditorErrorRange } from '../components/SqlEditor';
import {
  createQueryTab,
  newId,
  nextQueryTitle,
  type ActivityTab,
  type CompareTab,
  type ErTab,
  type QueryTab,
  type SchemaRef,
  type TableTab,
  type WorkspaceTab,
} from '../tabs';
import { confirmDialog } from '../../../core/lib/dialogs';

const samePath = (a: string, b: string) =>
  /^[a-z]:[\\/]/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * Manages the query and table tabs of the workspace.
 */
interface WorkspaceOptions {
  /** Database type of the connection (for string rules in the risky statement check). */
  databaseTypeOf?: (connectionId: string) => DatabaseType | null;
  /** Environment label of the connection; on production, risky statements are always confirmed. */
  environmentOf?: (connectionId: string) => EnvironmentInfo | null;
  /** Whether the connection supports manual transactions (ClickHouse does not). */
  supportsTransactions?: (connectionId: string) => boolean;
  /**
   * Asks for the values of the query's parameters; null if cancelled.
   */
  promptParameters?: (
    parameters: QueryParameter[],
    databaseType: DatabaseType | null,
  ) => Promise<Record<string, ParameterValue> | null>;
  /**
   * Confirmation for risky statements / data changes (with the affected row
   * count); true: run.
   */
  confirmRun?: (request: RunConfirmRequest) => Promise<boolean>;
}

/** A plain confirm when no review dialog is provided. */
function confirmPlain(statements: StatementReview[], environment: EnvironmentInfo | null): Promise<boolean> {
  const list = statements
    .slice(0, 5)
    .map((item) => `• ${item.reason ?? item.kind.toUpperCase()}: ${item.preview}`)
    .join('\n');
  const more = statements.length > 5 ? `\n… and ${statements.length - 5} more` : '';
  const where = environment ? ` on a ${environment.label.toUpperCase()} connection` : '';
  return confirmDialog({ message: `This query changes or deletes data${where}. Run it anyway?\n\n${list}${more}`, confirmLabel: 'Run', danger: true });
}

/** First cell of the count query result. */
function firstNumber(rows: Array<Record<string, unknown>>): number {
  const value = rows[0] ? Object.values(rows[0])[0] : undefined;
  const count = Number(value);
  if (value === null || value === undefined || !Number.isFinite(count)) {
    throw new Error('Unexpected count result');
  }
  return count;
}

/**
 * Database tabs on top of the shell's tab store: opening query, table, ER,
 * comparison and activity tabs, running queries and scripts, manual
 * transactions.
 */
export function useDatabaseTabs(
  store: TabStore<WorkspaceTab>,
  settings: AppSettings,
  options: WorkspaceOptions = {},
) {
  const { tabsRef, setTabs, setActiveTabId } = store;
  const databaseTypeOf = useRef(options.databaseTypeOf);
  const environmentOf = useRef(options.environmentOf);
  const supportsTransactions = useRef(options.supportsTransactions);
  const promptParameters = useRef(options.promptParameters);
  const confirmRun = useRef(options.confirmRun);
  const transactionMode = useRef(settings.transactionMode);
  useLayoutEffect(() => {
    databaseTypeOf.current = options.databaseTypeOf;
    environmentOf.current = options.environmentOf;
    supportsTransactions.current = options.supportsTransactions;
    promptParameters.current = options.promptParameters;
    confirmRun.current = options.confirmRun;
    transactionMode.current = settings.transactionMode;
  });

  /** Default mode for new tabs of the connection, based on settings. */
  const defaultManualCommit = useCallback((connectionId: string | null | undefined) => {
    if (!connectionId || supportsTransactions.current?.(connectionId) === false) return false;
    const mode = transactionMode.current;
    if (mode === 'manual') return true;
    return mode === 'production' && environmentOf.current?.(connectionId) === ENVIRONMENTS.production;
  }, []);


  const updateTab = store.updateTab as <T extends WorkspaceTab>(id: string, patch: Partial<T>) => void;

  const updateQueryTab = useCallback(
    (id: string, patch: Partial<QueryTab>) => updateTab<QueryTab>(id, patch),
    [updateTab],
  );

  const openQueryTab = useCallback(
    (init: Partial<Omit<QueryTab, 'kind' | 'id'>> = {}) => {
      const tab = createQueryTab({
        title: init.title ?? nextQueryTitle(tabsRef.current),
        manualCommit: defaultManualCommit(init.connectionId),
        ...init,
      });

      setTabs((previous) => [...previous, tab]);
      setActiveTabId(tab.id);

      return tab.id;
    },
    [setTabs, tabsRef, defaultManualCommit, setActiveTabId],
  );

  const openSavedQuery = useCallback(
    (saved: SavedQuery) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === 'query' && tab.savedQueryId === saved.id,
      );

      if (existing) {
        setActiveTabId(existing.id);
        return;
      }

      openQueryTab({
        title: saved.name,
        sql: saved.sql,
        connectionId: saved.connectionId,
        savedQueryId: saved.id,
        savedSql: saved.sql,
      });
    },
    [tabsRef, openQueryTab, setActiveTabId],
  );

  const openTableTab = useCallback(
    (
      connectionId: string,
      schema: string,
      table: string,
      tableType: 'table' | 'view',
      view?: TableTab['view'],
      filters?: TableFilter[],
    ) => {

      // For filtered opens (FK navigation), a tab already open with the same filter
      // is reused; otherwise a new tab opens so the user's original tab is untouched.
      const filterKey = JSON.stringify(filters?.length ? filters : []);
      const existing = tabsRef.current.find(
        (tab) =>
          tab.kind === 'table' &&
          tab.connectionId === connectionId &&
          tab.schema === schema &&
          tab.table === table &&
          JSON.stringify(tab.filters?.length ? tab.filters : []) === filterKey,
      );

      if (existing) {
        // If a view was requested (e.g. right-click → Show DDL), switch to it in the open tab.
        if (view && existing.kind === 'table' && existing.view !== view) {
          setTabs((previous) =>
            previous.map((tab) => (tab.id === existing.id && tab.kind === 'table' ? { ...tab, view } : tab)),
          );
        }
        setActiveTabId(existing.id);
        return;
      }

      const tab: TableTab = {
        kind: 'table',
        id: newId(),
        connectionId,
        schema,
        table,
        tableType,
        view: view ?? 'data',
        ...(filters?.length ? { filters } : {}),
      };

      setTabs((previous) => [...previous, tab]);
      setActiveTabId(tab.id);
    },
    [setTabs, tabsRef, setActiveTabId],
  );

  const openErTab = useCallback((connectionId: string, schema: string) => {
    const existing = tabsRef.current.find(
      (tab) =>
        tab.kind === 'er' && tab.connectionId === connectionId && tab.schema === schema,
    );

    if (existing) {
      setActiveTabId(existing.id);
      return;
    }

    const tab: ErTab = { kind: 'er', id: newId(), connectionId, schema };

    setTabs((previous) => [...previous, tab]);
    setActiveTabId(tab.id);
  }, [setTabs, tabsRef, setActiveTabId]);

  /** The connection's Activity Monitor tab (switches to it if already open). */
  const openActivityTab = useCallback((connectionId: string) => {
    const existing = tabsRef.current.find(
      (tab) => tab.kind === 'activity' && tab.connectionId === connectionId,
    );
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const tab: ActivityTab = { kind: 'activity', id: newId(), connectionId };
    setTabs((previous) => [...previous, tab]);
    setActiveTabId(tab.id);
  }, [setTabs, tabsRef, setActiveTabId]);

  /** New schema comparison tab; the source is preselected when given. */
  const openCompareTab = useCallback((source: SchemaRef | null = null) => {
    const tab: CompareTab = { kind: 'compare', id: newId(), connectionId: null, source, target: null };
    setTabs((previous) => [...previous, tab]);
    setActiveTabId(tab.id);
  }, [setTabs, setActiveTabId]);

  const queryTab = useCallback(
    (tabId: string) =>
      tabsRef.current.find((item): item is QueryTab => item.id === tabId && item.kind === 'query'),
    [tabsRef],
  );

  /** Prevents a second run in the same tab while the parameters dialog is open. */
  const preparing = useRef(new Set<string>());

  /**
   * Asks for parameters and substitutes the values. null if cancelled; throws
   * on invalid values. toOriginal: maps a position in the submitted SQL back to
   * the SQL the user wrote.
   */
  const prepareSql = useCallback(
    async (connectionId: string, sql: string) => {
      const identity = { sql, toOriginal: (offset: number) => offset };
      if (!settings.queryParameters || !promptParameters.current) return identity;

      const type = databaseTypeOf.current?.(connectionId) ?? null;
      const parameters = findParameters(sql, type);
      if (parameters.length === 0) return identity;

      const values = await promptParameters.current(parameters, type);
      if (!values) return null;

      const substituted = substituteParameters(sql, parameters, values, type);
      return { sql: substituted.sql, toOriginal: substituted.originalOffset };
    },
    [settings.queryParameters],
  );

  /**
   * sqlOverride: the text to run (e.g. the selection); offset: where it starts
   * in the editor. If the text comes from the editor, the error position is marked there.
   */
  const runQuery = useCallback(
    async (tabId: string, sqlOverride?: string, offset?: number) => {
      const tab = tabsRef.current.find(
        (item): item is QueryTab => item.id === tabId && item.kind === 'query',
      );

      if (!tab || tab.running || preparing.current.has(tabId)) return;

      const raw = sqlOverride ?? tab.sql;
      const written = raw.trim();
      // The error position is marked only if it maps to the editor text.
      const fromEditor = sqlOverride === undefined || offset !== undefined;
      const editorStart = (offset ?? 0) + (raw.length - raw.trimStart().length);
      const editorText = tab.sql;

      if (!tab.connectionId) {
        updateQueryTab(tabId, {
          error: 'Please select a database connection.',
          result: null,
          notice: null,
          panel: 'messages',
        });
        return;
      }

      if (!written) {
        updateQueryTab(tabId, {
          error: 'SQL query cannot be empty.',
          result: null,
          notice: null,
          errorRange: null,
          panel: 'messages',
        });
        return;
      }

      let prepared: Awaited<ReturnType<typeof prepareSql>>;
      preparing.current.add(tabId);
      try {
        prepared = await prepareSql(tab.connectionId, written);
      } catch (error) {
        updateQueryTab(tabId, {
          error: errorMessage(error, 'Invalid parameter value.'),
          result: null,
          notice: null,
          errorRange: null,
          panel: 'messages',
        });
        return;
      } finally {
        preparing.current.delete(tabId);
      }

      if (!prepared) {
        updateQueryTab(tabId, { notice: 'Query was not run.', error: null, panel: 'messages' });
        return;
      }
      const sql = prepared.sql;

      const environment = environmentOf.current?.(tab.connectionId) ?? null;
      const production = environment === ENVIRONMENTS.production;
      // Risky statements (always on production) and, depending on settings, all
      // UPDATE/DELETE statements are confirmed with the affected row count.
      const checkRisky = settings.confirmDangerousQueries || production;
      const checkWrites =
        settings.confirmDataChanges === 'always' ||
        (settings.confirmDataChanges === 'production' && production);
      const flagged =
        checkRisky || checkWrites
          ? reviewStatements(sql, databaseTypeOf.current?.(tab.connectionId) ?? null).filter(
              (item) => (checkRisky && item.reason) || (checkWrites && item.kind !== 'other'),
            )
          : [];

      if (flagged.length > 0) {
        const connectionId = tab.connectionId;
        const countRows = async (countSql: string) => {
          const counted = await connectionsApi.executeQuery(connectionId, {
            sql: countSql,
            queryId: newId(),
            ...(tab.schema ? { schema: tab.schema } : {}),
            maxRows: 1,
            timeoutMs: Math.min(settings.timeoutSeconds, 15) * 1000,
            skipHistory: true,
          });
          return firstNumber(counted.rows);
        };

        preparing.current.add(tabId);
        let confirmed: boolean;
        try {
          confirmed = confirmRun.current
            ? await confirmRun.current({ statements: flagged, environment, countRows })
            : await confirmPlain(flagged, environment);
        } finally {
          preparing.current.delete(tabId);
        }

        if (!confirmed) {
          updateQueryTab(tabId, {
            error: null,
            result: null,
            notice: 'Query was not run.',
            panel: 'messages',
          });
          return;
        }
      }

      const queryId = newId();
      // Manual commit: the session id is created on the first run.
      const sessionId = tab.manualCommit ? (tab.txSessionId ?? newId()) : null;

      // Statements: if there are several, the script runs statement by statement
      // and each one is marked in the editor gutter.
      const ranges = splitStatements(sql, databaseTypeOf.current?.(tab.connectionId) ?? null);
      const canMark = fromEditor && queryTab(tabId)?.sql === editorText;
      const toEditor = canMark ? (offset: number) => editorStart + prepared.toOriginal(offset) : null;
      const singleMark = (status: 'running' | 'ok' | 'error', detail?: string): StatementMarks | null =>
        toEditor && ranges.length === 1
          ? {
              epoch: queryId,
              sql: editorText,
              items: [{ from: toEditor(ranges[0].from), to: toEditor(ranges[0].to), status, detail }],
            }
          : null;

      updateQueryTab(tabId, {
        running: true,
        queryId,
        lastRunSql: sql,
        error: null,
        notice: null,
        output: [],
        errorRange: null,
        statementMarks: ranges.length > 1 ? { epoch: queryId, sql: editorText, items: [] } : singleMark('running'),
        progress: ranges.length > 1 ? { done: 0, total: ranges.length, failed: 0 } : null,
        ...(sessionId && { txSessionId: sessionId }),
      });

      if (ranges.length > 1) {
        const connectionId = tab.connectionId;
        const progress = new ScriptProgress(sql, ranges, toEditor);
        const marksFor = (running: boolean): StatementMarks | null =>
          toEditor ? { epoch: queryId, sql: editorText, items: progress.marks(running) } : null;

        // Events arrive often: the editor and panel update at most ~8 times per second.
        let timer: ReturnType<typeof setTimeout> | null = null;
        let shownOutput = 0;
        const flush = () => {
          timer = null;
          const output = progress.output.length !== shownOutput ? [...progress.output] : null;
          shownOutput = progress.output.length;
          updateQueryTab(tabId, {
            statementMarks: marksFor(true),
            progress: { done: progress.executed, total: progress.total, failed: progress.failed },
            ...(output && { output }),
          });
        };

        let failure: unknown = null;
        try {
          await connectionsApi.executeScript(
            connectionId,
            {
              sql,
              statements: ranges.flatMap((range) => [range.from, range.to]),
              onError: settings.scriptOnError,
              queryId,
              ...(tab.schema ? { schema: tab.schema } : {}),
              ...(sessionId ? { sessionId } : {}),
              maxRows: settings.maxRows,
              timeoutMs: settings.timeoutSeconds * 1000,
            },
            (event) => {
              progress.apply(event);
              timer ??= setTimeout(flush, 120);
            },
          );
        } catch (error) {
          failure = error;
        } finally {
          if (timer) clearTimeout(timer);
        }

        const result = progress.result(connectionId);
        const errorText =
          progress.errorText() ??
          (failure ? errorMessage(failure, 'Script execution failed.') : null) ??
          (progress.done ? null : 'The connection to the local service was lost.');
        const range = progress.errorRange();
        const current = queryTab(tabId);
        const transaction = progress.done?.transaction;

        updateQueryTab(tabId, {
          running: false,
          queryId: null,
          result,
          error: errorText,
          notice: progress.summaryNotice(),
          errorRange: range && current?.sql === editorText ? range : null,
          statementMarks: marksFor(false),
          progress: null,
          output: [...progress.output],
          panel: panelAfterRun({
            hasRows: Boolean(result && result.columns.length > 0),
            failed: Boolean(errorText),
            output: progress.output.length,
          }),
          ...(transaction && { tx: transaction }),
        });

        if (sessionId && (errorText || !transaction)) {
          void connectionsApi
            .transactionState(connectionId, sessionId)
            .then((tx) => updateQueryTab(tabId, { tx }))
            .catch(() => undefined);
        }
        return;
      }

      try {
        const result = await connectionsApi.executeQuery(tab.connectionId, {
          sql,
          queryId,
          ...(tab.schema ? { schema: tab.schema } : {}),
          ...(sessionId ? { sessionId } : {}),
          maxRows: settings.maxRows,
          timeoutMs: settings.timeoutSeconds * 1000,
        });

        const output = result.messages ?? [];
        updateQueryTab(tabId, {
          result,
          error: null,
          output,
          panel: panelAfterRun({ hasRows: result.columns.length > 0, failed: false, output: output.length }),
          statementMarks: singleMark(
            'ok',
            result.columns.length > 0
              ? `${result.rowCount.toLocaleString()} row(s)${result.truncated ? '+' : ''} returned · ${result.durationMs} ms`
              : `${result.rowCount.toLocaleString()} row(s) affected · ${result.durationMs} ms`,
          ),
          ...(result.transaction && { tx: result.transaction }),
        });
      } catch (error) {
        // If the database reported the error position, it is marked in the editor.
        const position = error instanceof ApiError ? error.details.errorPosition : undefined;
        const located = position && typeof position === 'object' ? locateError(sql, position) : null;
        const current = queryTab(tabId);
        let errorRange: EditorErrorRange | null = null;
        if (located && fromEditor && current?.sql === editorText) {
          const from = prepared.toOriginal(located.from);
          const to = Math.max(from + 1, prepared.toOriginal(located.to));
          errorRange = { from: editorStart + from, to: editorStart + to };
        }

        updateQueryTab(tabId, {
          result: null,
          error: errorMessage(error, 'Query execution failed.'),
          output: error instanceof ApiError ? errorOutput(error.details) : [],
          errorRange,
          statementMarks: singleMark('error', errorMessage(error, 'Query execution failed.').slice(0, 500)),
          panel: 'messages',
        });

        // The error may have affected the transaction (rolled back, connection lost).
        if (sessionId) {
          void connectionsApi
            .transactionState(tab.connectionId, sessionId)
            .then((tx) => updateQueryTab(tabId, { tx }))
            .catch(() => undefined);
        }
      } finally {
        updateQueryTab(tabId, { running: false, queryId: null });
      }
    },
    [queryTab, tabsRef, 
      prepareSql,
      settings.confirmDangerousQueries,
      settings.confirmDataChanges,
      settings.scriptOnError,
      settings.maxRows,
      settings.timeoutSeconds,
      updateQueryTab,
    ],
  );

  /** Fetches the query's estimated plan (the query is not executed). */
  const explainQuery = useCallback(
    async (tabId: string, sqlOverride?: string) => {
      const tab = tabsRef.current.find(
        (item): item is QueryTab => item.id === tabId && item.kind === 'query',
      );

      if (!tab || tab.explaining) return;

      const sql = (sqlOverride ?? tab.sql).trim();

      if (!tab.connectionId || !sql) {
        updateQueryTab(tabId, {
          panel: 'plan',
          plan: null,
          planError: !tab.connectionId
            ? 'Please select a database connection.'
            : 'SQL query cannot be empty.',
        });
        return;
      }

      let prepared: Awaited<ReturnType<typeof prepareSql>>;
      try {
        prepared = await prepareSql(tab.connectionId, sql);
      } catch (error) {
        updateQueryTab(tabId, {
          panel: 'plan',
          plan: null,
          planError: errorMessage(error, 'Invalid parameter value.'),
        });
        return;
      }
      if (!prepared) return;

      updateQueryTab(tabId, { explaining: true, panel: 'plan', planError: null });

      try {
        const plan = await connectionsApi.explain(tab.connectionId, prepared.sql, tab.schema);
        updateQueryTab(tabId, { plan, planError: null });
      } catch (error) {
        updateQueryTab(tabId, {
          plan: null,
          planError: errorMessage(error, 'Query plan could not be loaded.'),
        });
      } finally {
        updateQueryTab(tabId, { explaining: false });
      }
    },
    [tabsRef, prepareSql, updateQueryTab],
  );

  const cancelQuery = useCallback(
    async (tabId: string) => {
      const tab = tabsRef.current.find((item) => item.id === tabId);

      if (tab?.kind !== 'query' || !tab.queryId) return;

      try {
        const response = await queriesApi.cancel(tab.queryId);

        // The script stops before the next statement even if the driver cannot cancel.
        if (!response.cancelled && !tab.progress) {
          updateQueryTab(tabId, { notice: response.message });
        }
      } catch (error) {
        updateQueryTab(tabId, {
          notice: errorMessage(error, 'Query could not be cancelled.'),
        });
      }
    },
    [tabsRef, updateQueryTab],
  );

  /** Commits or rolls back the manual transaction; the session stays open. */
  const finishTransaction = useCallback(
    async (tabId: string, action: 'commit' | 'rollback'): Promise<boolean> => {
      const tab = queryTab(tabId);
      if (!tab?.connectionId || !tab.txSessionId || tab.txBusy || tab.running) return false;

      updateQueryTab(tabId, { txBusy: true, error: null, notice: null });
      try {
        const tx =
          action === 'commit'
            ? await connectionsApi.commitTransaction(tab.connectionId, tab.txSessionId)
            : await connectionsApi.rollbackTransaction(tab.connectionId, tab.txSessionId);
        updateQueryTab(tabId, {
          tx,
          notice: action === 'commit' ? 'Transaction committed.' : 'Transaction rolled back.',
          panel: 'messages',
        });
        return true;
      } catch (error) {
        updateQueryTab(tabId, {
          error: errorMessage(
            error,
            action === 'commit' ? 'Commit failed.' : 'Rollback failed.',
          ),
          panel: 'messages',
        });
        return false;
      } finally {
        updateQueryTab(tabId, { txBusy: false });
      }
    },
    [queryTab, updateQueryTab],
  );

  /**
   * Changes the tab's mode. Switching to auto-commit closes the session (with
   * pending changes, the caller must ask to commit/roll back first).
   */
  const setManualCommit = useCallback(
    (tabId: string, manual: boolean) => {
      const tab = queryTab(tabId);
      if (!tab || tab.manualCommit === manual) return;

      if (!manual && tab.connectionId && tab.txSessionId) {
        void connectionsApi.endTransaction(tab.connectionId, tab.txSessionId).catch(() => undefined);
      }
      updateQueryTab(tabId, { manualCommit: manual, txSessionId: null, tx: null });
    },
    [queryTab, updateQueryTab],
  );

  /**
   * Changes the tab's connection and closes the open session (with pending
   * changes, the caller must ask first).
   */
  const changeConnection = useCallback(
    (tabId: string, connectionId: string | null) => {
      const tab = queryTab(tabId);
      if (!tab || tab.connectionId === connectionId) return;

      if (tab.connectionId && tab.txSessionId) {
        void connectionsApi.endTransaction(tab.connectionId, tab.txSessionId).catch(() => undefined);
      }
      updateQueryTab(tabId, {
        connectionId,
        schema: null,
        txSessionId: null,
        tx: null,
        manualCommit:
          connectionId && supportsTransactions.current?.(connectionId) === false
            ? false
            : tab.manualCommit || defaultManualCommit(connectionId),
      });
    },
    [queryTab, defaultManualCommit, updateQueryTab],
  );

  /** Refreshes the session state of manual tabs from the service (e.g. after a connection edit). */
  const refreshTransactions = useCallback(
    (connectionId?: string) => {
      for (const tab of tabsRef.current) {
        if (tab.kind !== 'query' || !tab.connectionId || !tab.txSessionId) continue;
        if (connectionId && tab.connectionId !== connectionId) continue;
        const tabId = tab.id;
        void connectionsApi
          .transactionState(tab.connectionId, tab.txSessionId)
          .then((tx) => updateQueryTab(tabId, { tx }))
          .catch(() => undefined);
      }
    },
    [tabsRef, updateQueryTab],
  );

  /** Closes the table tabs of a deleted connection and detaches its query tabs. */
  const handleConnectionRemoved = useCallback((connectionId: string) => {
    setTabs((previous) => {
      const remaining = previous
        .filter(
          (tab) =>
            !(tab.kind !== 'query' && tab.connectionId === connectionId) &&
            !(tab.kind === 'compare' && tab.source?.connectionId === connectionId),
        )
        .map((tab) =>
          tab.kind === 'query' && tab.connectionId === connectionId
            ? { ...tab, connectionId: null, schema: null, txSessionId: null, tx: null }
            : tab,
        );

      return remaining.length > 0
        ? remaining
        : [createQueryTab({ title: 'query-1.sql' })];
    });

    setActiveTabId((active) =>
      tabsRef.current.some(
        (tab) =>
          tab.id === active &&
          tab.kind !== 'query' &&
          tab.connectionId === connectionId,
      )
        ? null
        : active,
    );
  }, [setTabs, tabsRef, setActiveTabId]);

  /** Renames a query tab (other tabs are named after the object they show). */
  const renameTab = useCallback((id: string, title: string) => {
    const name = title.trim();
    if (!name) return;
    setTabs((previous) =>
      previous.map((tab) => (tab.id === id && tab.kind === 'query' ? { ...tab, title: name } : tab)),
    );
  }, [setTabs]);

  /** Copy of a query tab (SQL, connection, schema) next to it, as a new unsaved tab. */
  const duplicateTab = useCallback(
    (id: string) => {
      const source = tabsRef.current.find((tab) => tab.id === id);
      if (source?.kind !== 'query') return;
      const base = source.title.replace(/\.sql$/i, '');
      const copy = createQueryTab({
        title: `${base} (copy).sql`,
        sql: source.sql,
        connectionId: source.connectionId,
        schema: source.schema,
        manualCommit: defaultManualCommit(source.connectionId),
      });
      setTabs((previous) => {
        const index = previous.findIndex((tab) => tab.id === id);
        const next = [...previous];
        next.splice(index + 1, 0, copy);
        return pinnedFirst(next);
      });
      setActiveTabId(copy.id);
    },
    [setTabs, tabsRef, defaultManualCommit, setActiveTabId],
  );

  /** Opens a script file, or switches to the tab that already has it. */
  const openFileTab = useCallback(
    (file: { filePath: string; name: string; text: string; bom: boolean; connectionId?: string | null }) => {
      const existing = tabsRef.current.find(
        (tab) => tab.kind === 'query' && tab.filePath !== null && samePath(tab.filePath, file.filePath),
      );
      if (existing) {
        setActiveTabId(existing.id);
        return existing.id;
      }
      return openQueryTab({
        title: file.name,
        sql: file.text,
        savedSql: file.text,
        filePath: file.filePath,
        fileBom: file.bom,
        ...(file.connectionId !== undefined && { connectionId: file.connectionId }),
      });
    },
    [tabsRef, openQueryTab, setActiveTabId],
  );

  return {
    updateTab,
    updateQueryTab,
    openQueryTab,
    openSavedQuery,
    openTableTab,
    openErTab,
    openCompareTab,
    openActivityTab,
    renameTab,
    duplicateTab,
    openFileTab,
    runQuery,
    explainQuery,
    cancelQuery,
    finishTransaction,
    setManualCommit,
    changeConnection,
    refreshTransactions,
    handleConnectionRemoved,
  };
}

export type DatabaseTabs = ReturnType<typeof useDatabaseTabs>;
