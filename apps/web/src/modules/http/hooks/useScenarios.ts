import { useCallback, useEffect, useState } from 'react';
import type { HttpScenario } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import { alertDialog } from '../../../core/lib/dialogs';
import { httpApi } from '../api';

/** The saved test scenarios (loaded from the service); every change reloads the list. */
export function useScenarios() {
  const [scenarios, setScenarios] = useState<HttpScenario[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setScenarios(await httpApi.scenarios());
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'Scenarios could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    let live = true;
    httpApi
      .scenarios()
      .then((loaded) => live && setScenarios(loaded))
      .catch((failure: unknown) => live && setError(errorMessage(failure, 'Scenarios could not be loaded.')));
    return () => {
      live = false;
    };
  }, []);

  /** Runs a change and reloads; failures are reported with an alert. */
  const change = useCallback(
    async <T,>(action: () => Promise<T>, failed = 'The change could not be saved.'): Promise<T | null> => {
      try {
        const result = await action();
        await reload();
        return result;
      } catch (failure) {
        void alertDialog(errorMessage(failure, failed));
        await reload();
        return null;
      }
    },
    [reload],
  );

  return { scenarios, error, reload, change };
}

export type Scenarios = ReturnType<typeof useScenarios>;
