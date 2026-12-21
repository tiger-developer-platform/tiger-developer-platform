import { useCallback, useEffect, useMemo, useState } from 'react';
import type { HttpEnvironment, SaveHttpEnvironmentPayload } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { httpApi } from '../api';
import { variablesOf } from '@tiger-developer-platform/http-engine/request';
import { alertDialog } from '../../../core/lib/dialogs';

const ACTIVE_KEY = 'tiger.http.environment';

/** Environments from the service and the one in use (remembered on this device). */
export function useEnvironments() {
  const [environments, setEnvironments] = useState<HttpEnvironment[]>([]);
  const [activeId, setActiveIdState] = useState<string | null>(() => readStorage<string | null>(ACTIVE_KEY, null));

  const reload = useCallback(async () => {
    try {
      setEnvironments(await httpApi.environments());
    } catch {
      // The service may still be starting; the list stays empty until the next change.
    }
  }, []);

  useEffect(() => {
    let live = true;
    httpApi
      .environments()
      .then((loaded) => live && setEnvironments(loaded))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const setActiveId = useCallback((id: string | null) => {
    setActiveIdState(id);
    writeStorage(ACTIVE_KEY, id);
  }, []);

  const active = environments.find((environment) => environment.id === activeId) ?? null;
  const variables = useMemo(() => variablesOf(active), [active]);

  /** Creates (id null) or updates an environment; returns it, or null after an alert. */
  const save = useCallback(
    async (id: string | null, payload: SaveHttpEnvironmentPayload) => {
      try {
        const saved = id ? await httpApi.updateEnvironment(id, payload) : await httpApi.createEnvironment(payload);
        await reload();
        return saved;
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The environment could not be saved.'));
        return null;
      }
    },
    [reload],
  );

  const remove = useCallback(
    async (id: string) => {
      try {
        await httpApi.deleteEnvironment(id);
        if (activeId === id) setActiveId(null);
        await reload();
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The environment could not be deleted.'));
      }
    },
    [activeId, reload, setActiveId],
  );

  return { environments, active, activeId, setActiveId, variables, save, remove };
}

export type Environments = ReturnType<typeof useEnvironments>;
