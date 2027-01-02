import type { ActiveRun, RunConfiguration, RunType } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { readStorage, writeStorage } from '../../core/lib/storage';
import { runsApi } from './runsApi';

const SELECTED_KEY = 'tiger.projects.runConfiguration';
const LIVE_MS = 1000;
/** A program can also be started again from its terminal. */
const IDLE_MS = 4000;

export interface Runs {
  types: RunType[];
  configurations: RunConfiguration[];
  /** The one the Run button starts. */
  selected: RunConfiguration | null;
  select: (id: string) => void;
  runOf: (id: string) => ActiveRun | undefined;
  reload: () => Promise<RunConfiguration[]>;
  refresh: () => Promise<void>;
}

/** The run configurations, and which of them run. */
export function useRuns(enabled: boolean, projects: unknown): Runs {
  const [types, setTypes] = useState<RunType[]>([]);
  const [configurations, setConfigurations] = useState<RunConfiguration[]>([]);
  const [active, setActive] = useState<ActiveRun[]>([]);
  const [selectedId, setSelectedId] = useState(() => readStorage<string | null>(SELECTED_KEY, null));
  const last = useRef('[]');

  const reload = useCallback(async () => {
    const list = await runsApi.list();
    setConfigurations(list);
    return list;
  }, []);
  const refresh = useCallback(async () => {
    const list = await runsApi.active().catch(() => null);
    const text = JSON.stringify(list);
    if (list && text !== last.current) setActive(list);
    if (list) last.current = text;
  }, []);

  // Also when the projects change: theirs are deleted with them.
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => {
      runsApi.types().then(setTypes, () => undefined);
      reload().catch(() => undefined);
      void refresh();
    });
    return () => window.clearTimeout(timer);
  }, [enabled, projects, reload, refresh]);

  const some = enabled && configurations.length > 0;
  const live = active.some(({ state }) => state !== 'ended');
  useEffect(() => {
    if (!some) return;
    const timer = window.setInterval(() => void (document.visibilityState === 'visible' && refresh()), live ? LIVE_MS : IDLE_MS);
    return () => window.clearInterval(timer);
  }, [some, live, refresh]);

  const select = useCallback((id: string) => {
    writeStorage(SELECTED_KEY, id);
    setSelectedId(id);
  }, []);

  return {
    types,
    configurations,
    selected: configurations.find(({ id }) => id === selectedId) ?? configurations[0] ?? null,
    select,
    runOf: (id) => active.find((run) => run.configurationId === id),
    reload,
    refresh,
  };
}
