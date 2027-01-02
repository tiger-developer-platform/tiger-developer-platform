import type { MessagingConnection, MessagingDestination } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { messagingApi } from './api';

/** What is in a broker, as far as it was loaded. */
export interface LoadedDestinations {
  items: MessagingDestination[] | null;
  loading: boolean;
  error: string | null;
}

export interface MessagingCatalog {
  connections: MessagingConnection[] | null;
  error: string | null;
  destinations: Record<string, LoadedDestinations>;
  reload: () => Promise<void>;
  /** Reads the topics and queues of a connection (again). */
  load: (connectionId: string) => Promise<void>;
  /** Forgets them, for example when the connection changed. */
  forget: (connectionId: string) => void;
}

/** What the panel and the tabs share. Brokers are only asked when something of them is shown. */
export function useMessagingCatalog(): MessagingCatalog {
  const [connections, setConnections] = useState<MessagingConnection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [destinations, setDestinations] = useState<Record<string, LoadedDestinations>>({});

  const reload = useCallback(async () => {
    try {
      setConnections(await messagingApi.connections());
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'The connections could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    // The state is set once the answer is there.
    void reload();
  }, [reload]);

  const load = useCallback(async (connectionId: string) => {
    setDestinations((before) => ({ ...before, [connectionId]: { items: before[connectionId]?.items ?? null, loading: true, error: null } }));
    try {
      const items = await messagingApi.destinations(connectionId);
      setDestinations((before) => ({ ...before, [connectionId]: { items, loading: false, error: null } }));
    } catch (failure) {
      setDestinations((before) => ({ ...before, [connectionId]: { items: null, loading: false, error: errorMessage(failure, 'The broker could not be read.') } }));
    }
  }, []);

  const forget = useCallback((connectionId: string) => {
    setDestinations((before) => Object.fromEntries(Object.entries(before).filter(([id]) => id !== connectionId)));
  }, []);

  return { connections, error, destinations, reload, load, forget };
}
