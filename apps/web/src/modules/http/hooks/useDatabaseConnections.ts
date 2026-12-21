import { useCallback, useEffect, useState } from 'react';
import type { ConnectionProfile } from '@tiger-developer-platform/contracts';

import { connectionsApi } from '../../database/api/connections';

export interface DatabaseConnections {
  /** null until loaded. */
  list: ConnectionProfile[] | null;
  /** Loads the list again (connections are added in the database module). */
  reload: () => Promise<ConnectionProfile[]>;
}

/** The saved database connections, for the database steps of scenarios. */
export function useDatabaseConnections(): DatabaseConnections {
  const [list, setList] = useState<ConnectionProfile[] | null>(null);

  const reload = useCallback(async () => {
    try {
      const loaded = await connectionsApi.findAll();
      setList(loaded);
      return loaded;
    } catch {
      setList((current) => current ?? []);
      return [];
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    connectionsApi
      .findAll()
      .then((loaded) => !cancelled && setList(loaded))
      .catch(() => !cancelled && setList([]));
    return () => {
      cancelled = true;
    };
  }, []);

  return { list, reload };
}
