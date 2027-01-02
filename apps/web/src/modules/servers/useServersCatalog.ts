import type { ManagedServer, ServerProduct } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { serversApi } from './api';

const INTERVAL_MS = 1000;

export interface ServersCatalog {
  servers: ManagedServer[] | null;
  products: ServerProduct[] | null;
  error: string | null;
  reload: () => Promise<void>;
  /** Keeps the list up to date while something shows it; returns the function that ends it. */
  watch: () => () => void;
}

/** What the panel and the tabs share. */
export function useServersCatalog(): ServersCatalog {
  const [servers, setServers] = useState<ManagedServer[] | null>(null);
  const [products, setProducts] = useState<ServerProduct[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watchers, setWatchers] = useState(0);
  const last = useRef('');
  const asked = useRef(0);

  const reload = useCallback(async () => {
    const number = ++asked.current;
    try {
      const list = await serversApi.list();
      // An answer that was overtaken by a later one is old.
      if (number !== asked.current) return;
      const text = JSON.stringify(list);
      // The same again must not draw the window anew every second.
      if (text !== last.current) setServers(list);
      last.current = text;
      setError(null);
    } catch (failure) {
      if (number === asked.current) setError(errorMessage(failure, 'The servers could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void reload());
    return () => window.clearTimeout(timer);
  }, [reload]);
  const loaded = servers !== null;
  useEffect(() => {
    if (loaded) serversApi.products().then(setProducts, () => undefined);
  }, [loaded]);

  const watched = watchers > 0;
  useEffect(() => {
    if (!watched) return;
    let busy = false;
    const ask = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      await reload();
      busy = false;
    };
    void ask();
    const timer = window.setInterval(() => void ask(), INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [watched, reload]);

  const watch = useCallback(() => {
    setWatchers((count) => count + 1);
    return () => setWatchers((count) => count - 1);
  }, []);

  return { servers, products, error, reload, watch };
}
