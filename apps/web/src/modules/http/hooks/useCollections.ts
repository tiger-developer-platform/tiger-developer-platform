import { useCallback, useEffect, useState } from 'react';
import type { HttpCollectionsTree } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import { httpApi } from '../api';
import { alertDialog } from '../../../core/lib/dialogs';

/** The saved collections (loaded from the service); every change reloads the tree. */
export function useCollections() {
  const [tree, setTree] = useState<HttpCollectionsTree | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setTree(await httpApi.collections());
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'Collections could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    let live = true;
    httpApi
      .collections()
      .then((loaded) => live && setTree(loaded))
      .catch((failure: unknown) => live && setError(errorMessage(failure, 'Collections could not be loaded.')));
    return () => {
      live = false;
    };
  }, []);

  /** Runs a change and reloads; failures are reported with an alert. */
  const change = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T | null> => {
      try {
        const result = await action();
        await reload();
        return result;
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The change could not be saved.'));
        await reload();
        return null;
      }
    },
    [reload],
  );

  return { tree, error, reload, change };
}

export type Collections = ReturnType<typeof useCollections>;
