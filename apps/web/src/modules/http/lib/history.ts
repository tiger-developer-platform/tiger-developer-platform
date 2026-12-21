import { useCallback, useState } from 'react';

import { readStorage, writeStorage } from '../../../core/lib/storage';
import { createRequest, newId, withoutSecrets, type HttpRequestDraft } from '@tiger-developer-platform/http-engine/request';

/** History keeps no auth secrets (it is stored as plain text on this device). */
const forHistory = (request: HttpRequestDraft): HttpRequestDraft => ({ ...request, auth: withoutSecrets(request.auth) });

const HISTORY_KEY = 'tiger.http.history';
const MAX_ENTRIES = 200;

export interface HistoryEntry {
  id: string;
  /** Time sent (ms since epoch). */
  at: number;
  request: HttpRequestDraft;
  /** Response status, or null when the request failed. */
  status: number | null;
  totalMs: number | null;
}

function readHistory(): HistoryEntry[] {
  const stored = readStorage<unknown>(HISTORY_KEY, []);
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Partial<HistoryEntry>;
    return [
      {
        id: typeof item.id === 'string' ? item.id : newId(),
        at: typeof item.at === 'number' ? item.at : 0,
        request: forHistory(createRequest(item.request)),
        status: typeof item.status === 'number' ? item.status : null,
        totalMs: typeof item.totalMs === 'number' ? item.totalMs : null,
      },
    ];
  });
}

/** Sent requests on this device, newest first. */
export function useHttpHistory() {
  const [history, setHistory] = useState(readHistory);

  const change = useCallback((update: (entries: HistoryEntry[]) => HistoryEntry[]) => {
    setHistory((entries) => {
      const next = update(entries).slice(0, MAX_ENTRIES);
      writeStorage(HISTORY_KEY, next);
      return next;
    });
  }, []);

  const add = useCallback(
    (entry: Omit<HistoryEntry, 'id' | 'at'>) => change((entries) => [{ ...entry, request: forHistory(entry.request), id: newId(), at: Date.now() }, ...entries]),
    [change],
  );
  const remove = useCallback((id: string) => change((entries) => entries.filter((entry) => entry.id !== id)), [change]);
  const clear = useCallback(() => change(() => []), [change]);

  return { history, add, remove, clear };
}
