import type { MessagingConnection, MessagingGroup } from '@tiger-developer-platform/contracts';
import { Fragment, useCallback, useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { ChevronDown, ChevronRight, RefreshCw } from '../../../core/icons';
import { messagingApi } from '../api';
import { countText } from '../lib/format';
import { cellClass, controlClass, headCellClass, iconButtonClass, Notice, plainButtonClass } from './ui';

interface GroupsViewProps {
  connection: MessagingConnection;
  /** Only the groups that read it. */
  destination?: string;
  onOpenDestination?: (name: string) => void;
}

const STATES: Record<string, string> = { stable: 'text-emerald-400', empty: 'text-(--c-737d8d)', dead: 'text-red-400' };

/** Applications that read from the broker, and how far behind they are. */
export default function GroupsView({ connection, destination, onOpenDestination }: GroupsViewProps) {
  const [groups, setGroups] = useState<MessagingGroup[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const { id } = connection;

  const ask = useCallback(
    () =>
      messagingApi.groups(id, destination).then(
        (found) => {
          setGroups(found);
          setError(null);
          setLoading(false);
        },
        (failure: unknown) => {
          setError(errorMessage(failure, 'The consumer groups could not be read.'));
          setLoading(false);
        },
      ),
    [id, destination],
  );
  useEffect(() => {
    // The state is set once the answer is there.
    void ask();
  }, [ask]);
  const reload = () => {
    setLoading(true);
    void ask();
  };
  const toggle = (group: string) => {
    const next = new Set(open);
    if (!next.delete(group)) next.add(group);
    setOpen(next);
  };

  const needle = search.trim().toLowerCase();
  const shown = (groups ?? []).filter((group) => !needle || group.id.toLowerCase().includes(needle) || group.positions.some((position) => position.destination.toLowerCase().includes(needle)));

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-0f1117) text-xs text-(--c-d5d8df)">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3">
        <span className="font-semibold text-(--c-aab1bd)">Consumer groups</span>
        {groups && <span className="text-(--c-626b7a)">{groups.length}</span>}
        <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search" aria-label="Search consumer groups" className={`${controlClass} ml-2 w-52`} />
        <button type="button" onClick={reload} disabled={loading} title="Refresh" aria-label="Refresh" className={`${iconButtonClass} ml-auto`}>
          <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {error ? (
          <Notice error action={<button type="button" onClick={reload} className={plainButtonClass}>Try again</button>}>{error}</Notice>
        ) : !groups ? (
          <Notice loading>Reading the consumer groups…</Notice>
        ) : shown.length === 0 ? (
          <Notice>{groups.length ? 'Nothing matches.' : destination === undefined ? 'No application reads from this broker as a consumer group.' : 'No consumer group has read this topic.'}</Notice>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                <th className={headCellClass}>Group</th>
                <th className={headCellClass}>State</th>
                <th className={`${headCellClass} text-right`}>Members</th>
                <th className={`${headCellClass} text-right`} title="Messages not read yet">Lag</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((group) => {
                const expanded = open.has(group.id);
                return (
                  <Fragment key={group.id}>
                    <tr className="border-b border-(--c-1a1e27) hover:bg-(--c-171b24)">
                      <td className={`${cellClass} max-w-0 w-full`}>
                        <button type="button" aria-expanded={expanded} onClick={() => toggle(group.id)} className="flex w-full min-w-0 items-center gap-1.5 text-left">
                          {expanded ? <ChevronDown size={13} className="shrink-0 text-(--c-626b7a)" /> : <ChevronRight size={13} className="shrink-0 text-(--c-626b7a)" />}
                          <span className="truncate font-medium">{group.id}</span>
                          <span className="truncate text-(--c-626b7a)">{[...new Set(group.positions.map((position) => position.destination))].slice(0, 4).join(', ')}</span>
                        </button>
                      </td>
                      <td className={`${cellClass} ${STATES[group.state.toLowerCase()] ?? 'text-amber-400'}`}>{group.state}</td>
                      <td className={`${cellClass} text-right tabular-nums`}>{countText(group.members)}</td>
                      <td className={`${cellClass} text-right font-medium tabular-nums ${group.lag ? 'text-amber-400' : ''}`}>{countText(group.lag)}</td>
                    </tr>
                    {expanded && (
                      <tr className="border-b border-(--c-1a1e27) bg-(--c-12151c)">
                        <td colSpan={4} className="px-8 py-2">
                          <Positions group={group} onOpenDestination={onOpenDestination} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function Positions({ group, onOpenDestination }: { group: MessagingGroup; onOpenDestination?: (name: string) => void }) {
  if (!group.positions.length) return <p className="text-(--c-626b7a)">The broker keeps no positions for this group.</p>;
  return (
    <table className="w-full border-collapse text-[11.5px]">
      <thead>
        <tr className="text-left text-[11px] text-(--c-737d8d)">
          <th className="py-1 pr-4 font-medium">Topic</th>
          <th className="py-1 pr-4 text-right font-medium">Partition</th>
          <th className="py-1 pr-4 text-right font-medium">Position</th>
          <th className="py-1 pr-4 text-right font-medium">End</th>
          <th className="py-1 pr-4 text-right font-medium">Lag</th>
          <th className="py-1 font-medium">Read by</th>
        </tr>
      </thead>
      <tbody>
        {group.positions.map((position) => (
          <tr key={`${position.destination}:${position.partition}`}>
            <td className="py-0.5 pr-4">
              {onOpenDestination ? <button type="button" onClick={() => onOpenDestination(position.destination)} className="text-left text-blue-400 hover:underline">{position.destination}</button> : position.destination}
            </td>
            <td className="py-0.5 pr-4 text-right tabular-nums">{position.partition}</td>
            <td className="py-0.5 pr-4 text-right tabular-nums">{position.offset}</td>
            <td className="py-0.5 pr-4 text-right tabular-nums">{position.end ?? '–'}</td>
            <td className={`py-0.5 pr-4 text-right tabular-nums ${position.lag ? 'text-amber-400' : ''}`}>{countText(position.lag)}</td>
            <td className="py-0.5 text-(--c-858d9b)">{position.member ?? '–'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
