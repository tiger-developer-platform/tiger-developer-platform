import { useEffect, useRef } from 'react';

/**
 * Tells other modules that stored data they show was changed elsewhere (for
 * example, the load module creating HTTP collections from a JMeter import),
 * so they reload it. Modules do not import each other; they share a topic name.
 */
/** 'database:connections': the list of connections was loaded again or changed. */
/** 'http:saved': the HTTP client loaded its saved data again after a change. */
export type DataTopic = 'http:saved' | 'http:collections' | 'http:scenarios' | 'database:connections' | 'ai:settings' | 'ai:mcp';

const listeners = new Map<DataTopic, Set<() => void>>();

export function notifyDataChanged(...topics: DataTopic[]): void {
  for (const topic of topics) for (const listener of listeners.get(topic) ?? []) listener();
}

/** Calls `onChange` (the latest one) when the topic's data changed elsewhere. */
export function useDataChanged(topic: DataTopic, onChange: () => void): void {
  const latest = useRef(onChange);
  useEffect(() => {
    latest.current = onChange;
  });
  useEffect(() => {
    const listener = () => latest.current();
    const set = listeners.get(topic) ?? new Set();
    set.add(listener);
    listeners.set(topic, set);
    return () => {
      set.delete(listener);
    };
  }, [topic]);
}
