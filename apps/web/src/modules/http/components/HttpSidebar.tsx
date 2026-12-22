import { useMemo, useState, type ReactNode } from 'react';

import { FolderPlus, FolderTree, History, ListChecks, LocateFixed, Network, Plus, Search, Settings, ShieldCheck, Trash2, Upload, X, Zap } from '../../../core/icons';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import type { HistoryEntry } from '../lib/history';
import { urlLabel } from '@tiger-developer-platform/http-engine/request';
import { METHOD_COLORS, methodShort, statusColor } from '../../../core/lib/methodStyle';
import { confirmDialog } from '../../../core/lib/dialogs';

type View = 'collections' | 'history' | 'scenarios';
const VIEWS: View[] = ['collections', 'history', 'scenarios'];
const VIEW_KEY = 'tiger.http.sidebarView';

interface HttpSidebarProps {
  /** The collections tree (shown in the Collections view). */
  collections: ReactNode;
  /** The test scenarios (shown in the Scenarios view). */
  scenarios: ReactNode;
  history: HistoryEntry[];
  onNew: () => void;
  onNewWebSocket: () => void;
  onOpen: (entry: HistoryEntry) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  onEnvironments: () => void;
  onSettings: () => void;
  /** Whether the active tab is a saved request that can be selected in the tree. */
  canLocate: boolean;
  /** Selects the opened request in the collections tree. */
  onLocate: () => void;
  onNewCollection: () => void;
  onImport: () => void;
  onCertificates: () => void;
}

/** "Today", "Yesterday" or the date: groups of the history list. */
function dayLabel(at: number): string {
  const day = new Date(at);
  const today = new Date();
  const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((startOf(today) - startOf(day)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** HTTP client panel: saved collections, and the history of sent requests. */
export default function HttpSidebar({
  collections,
  scenarios,
  history,
  onNew,
  onNewWebSocket,
  onOpen,
  onRemove,
  onClear,
  onEnvironments,
  onSettings,
  canLocate,
  onLocate,
  onNewCollection,
  onImport,
  onCertificates,
}: HttpSidebarProps) {
  const iconButton = 'rounded-md p-1.5 text-gray-400 hover:bg-(--c-292e39) disabled:opacity-40 disabled:hover:bg-transparent';
  const [search, setSearch] = useState('');
  const [view, setViewState] = useState<View>(() => VIEWS.find((item) => item === readStorage<string>(VIEW_KEY, 'collections')) ?? 'collections');
  const setView = (next: View) => {
    setViewState(next);
    writeStorage(VIEW_KEY, next);
  };

  /** Runs a command of the collections tree, showing the tree first if needed. */
  const inCollections = (command: () => void) => {
    if (view === 'collections') {
      command();
      return;
    }
    setView('collections');
    // After the collections tree mounts.
    requestAnimationFrame(command);
  };

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const shown = needle
      ? history.filter((entry) => `${entry.request.method} ${entry.request.url}`.toLowerCase().includes(needle))
      : history;
    const byDay = new Map<string, HistoryEntry[]>();
    for (const entry of shown) {
      const label = dayLabel(entry.at);
      byDay.set(label, [...(byDay.get(label) ?? []), entry]);
    }
    return [...byDay];
  }, [history, search]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Same header as the database explorer's. */}
      <div className="flex shrink-0 items-center justify-between px-3 pb-2 pl-4 pt-3">
        <span className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-widest text-(--c-858d9b)">HTTP</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title={canLocate ? 'Select the opened request' : 'The opened tab is not a saved request'}
            aria-label="Select the opened request"
            disabled={!canLocate}
            onClick={() => inCollections(onLocate)}
            className={iconButton}
          >
            <LocateFixed size={15} />
          </button>
          <button type="button" title="New collection" aria-label="New collection" onClick={() => inCollections(onNewCollection)} className={iconButton}>
            <FolderPlus size={15} />
          </button>
          <button type="button" title="Import a file, Postman export or cURL" aria-label="Import" onClick={onImport} className={iconButton}>
            <Upload size={15} />
          </button>
          <button type="button" title="Client certificates" aria-label="Certificates" onClick={onCertificates} className={iconButton}>
            <ShieldCheck size={15} />
          </button>
          <button
            type="button"
            onClick={onNewWebSocket}
            title="New WebSocket connection"
            aria-label="New WebSocket connection"
            className={iconButton}
          >
            <Zap size={15} />
          </button>
          <button
            type="button"
            onClick={onNew}
            title="New request"
            className="flex items-center gap-1 rounded-md bg-blue-500/15 px-2 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-500/25"
          >
            <Plus size={13} />
            New
          </button>
        </div>
      </div>

      {view === 'collections' ? (
        <div className="min-h-0 flex-1">{collections}</div>
      ) : view === 'scenarios' ? (
        <div className="min-h-0 flex-1">{scenarios}</div>
      ) : (
        <>
          <div className="shrink-0 px-3 pb-2">
            <div className="flex items-center gap-2 rounded-md border border-(--c-2b303b) bg-(--c-111318) px-2">
              <Search size={13} className="shrink-0 text-(--c-626b7a)" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search history"
                aria-label="Search history"
                className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
              />
              {search && (
                <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-(--c-626b7a) hover:text-white">
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto pb-2" aria-label="History">
            {groups.length === 0 && (
              <p className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">
                {history.length === 0 ? 'Requests you send appear here.' : 'No request matches.'}
              </p>
            )}
            {groups.map(([day, entries]) => (
              <section key={day}>
                <h3 className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-(--c-626b7a)">{day}</h3>
                <ul>
                  {entries.map((entry) => (
                    <li key={entry.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => onOpen(entry)}
                        title={`${entry.request.method} ${entry.request.url}\n${new Date(entry.at).toLocaleString()}`}
                        className="flex w-full items-center gap-2 px-3 py-1.5 pr-8 text-left hover:bg-(--c-202530)"
                      >
                        <span className={`w-8 shrink-0 font-mono text-[10px] font-bold ${METHOD_COLORS[entry.request.method]}`}>
                          {methodShort(entry.request.method)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-xs text-(--c-c4c9d2)">{urlLabel(entry.request.url) || '(no URL)'}</span>
                        <span className={`shrink-0 font-mono text-[10px] ${statusColor(entry.status)}`}>{entry.status ?? 'ERR'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(entry.id)}
                        title="Remove from history"
                        aria-label="Remove from history"
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:text-red-400 group-hover:opacity-100 focus:opacity-100"
                      >
                        <X size={12} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          {history.length > 0 && (
            <div className="shrink-0 border-t border-(--c-252a33) px-3 py-2">
              <button
                type="button"
                onClick={async () => {
                  if (await confirmDialog({ message: 'Remove every request from the history?', confirmLabel: 'Clear', danger: true })) onClear();
                }}
                className="flex items-center gap-1.5 text-[11px] text-(--c-737d8d) hover:text-red-400"
              >
                <Trash2 size={12} />
                Clear history
              </button>
            </div>
          )}
        </>
      )}

      {/* Same bar as the database explorer's: the two views, then dialogs. */}
      <div role="tablist" aria-label="HTTP panel" className="grid shrink-0 grid-cols-5 gap-0.5 border-t border-(--c-292d36) p-1.5">
        {([
          [FolderTree, 'Collections', 'Saved requests', 'collections'],
          [History, 'History', 'Sent requests', 'history'],
          [ListChecks, 'Scenarios', 'API test scenarios', 'scenarios'],
        ] as const).map(([Icon, label, title, item]) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={view === item}
            title={title}
            onClick={() => setView(item)}
            className={`flex flex-col items-center gap-0.5 rounded-md py-1.5 ${
              view === item ? 'bg-(--c-252a34) text-gray-100' : 'text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200'
            }`}
          >
            <Icon size={15} />
            <span className="text-[10px]">{label}</span>
          </button>
        ))}
        {([
          [Network, 'Environments', 'HTTP environments', onEnvironments],
          [Settings, 'Settings', 'Settings', onSettings],
        ] as const).map(([Icon, label, title, onClick]) => (
          <button
            key={label}
            type="button"
            title={title}
            onClick={onClick}
            className="flex flex-col items-center gap-0.5 rounded-md py-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200"
          >
            <Icon size={15} />
            <span className="text-[10px]">{label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
