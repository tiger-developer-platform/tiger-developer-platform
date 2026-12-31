import type { ConnectionProfile, MigrationMapping, MigrationRunSummary } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useState } from 'react';

import { databasesApi } from '../../core/api/databases';
import { errorMessage } from '../../core/api/client';
import { useDataChanged } from '../../core/lib/dataChanges';
import { migrationsApi } from './api';

const POLL_MS = 2000;

export const isGoing = (run: Pick<MigrationRunSummary, 'status'>) => run.status === 'running' || run.status === 'stopping';

/** What the module's panel and tabs share: connections, saved mappings and runs. */
export interface MigrationCatalog {
  connections: ConnectionProfile[];
  mappings: MigrationMapping[] | null;
  runs: MigrationRunSummary[] | null;
  error: string | null;
  reload: () => Promise<void>;
}

export function useMigrationCatalog(): MigrationCatalog {
  const [state, setState] = useState<Omit<MigrationCatalog, 'reload'>>({ connections: [], mappings: null, runs: null, error: null });

  const reload = useCallback(async () => {
    try {
      const [connections, mappings, runs] = await Promise.all([databasesApi.connections(), migrationsApi.mappings(), migrationsApi.runs()]);
      setState({ connections, mappings, runs, error: null });
    } catch (error) {
      setState((before) => ({ ...before, error: errorMessage(error, 'The migrations could not be loaded.') }));
    }
  }, []);

  useEffect(() => {
    // The state is set once the answers are there.
    void reload();
  }, [reload]);
  useDataChanged('database:connections', () => void reload());

  const going = state.runs?.some(isGoing) ?? false;
  useEffect(() => {
    if (!going) return;
    let cancelled = false;
    let timer = 0;
    const next = () => {
      timer = window.setTimeout(() => {
        migrationsApi.runs().then(
          (runs) => {
            if (cancelled) return;
            setState((before) => ({ ...before, runs }));
            next();
          },
          () => !cancelled && next(),
        );
      }, POLL_MS);
    };
    next();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [going]);

  return { ...state, reload };
}
