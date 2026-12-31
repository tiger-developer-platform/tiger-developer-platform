import { useState } from 'react';
import type { MigrationConnection, MigrationRun, MigrationSide, MigrationStats } from '@tiger-developer-platform/contracts';

import { ChevronDown, ChevronUp } from '../../../core/icons';
import { bytesText, countText, durationText, sideSpeed, slowerText } from '../lib/migration';

const DOING: Record<MigrationConnection['state'], [string, string]> = {
  connecting: ['Connecting', 'text-gray-400'],
  reading: ['Reading', 'text-blue-400'],
  writing: ['Writing', 'text-emerald-400'],
  waiting: ['Waiting for the other side', 'text-gray-500'],
  pausing: ['Paused by the speed limit', 'text-amber-400'],
};

const openText = (count: number) => `${count} connection${count === 1 ? '' : 's'} open`;

/** Below the tables of a run: its connections, which side is slower, and figures of the copy. */
export default function RunDetails({ run }: { run: MigrationRun }) {
  const [open, setOpen] = useState(true);
  const { activity, stats, definition } = run;
  // Runs of earlier versions have no figures.
  if (!activity && !stats) return null;
  const { parallel, batchRows, rowsPerSecond } = definition.options;
  const updating = run.kind === 'update';
  // An update inside the database reads nothing over the network.
  const copies = !updating || run.progress.some((table) => table.method === 'work');
  const onTheWay = run.progress.reduce((sum, table) => sum + Math.max(0, table.read - table.written - table.skipped - table.rejected), 0);
  const slower = activity && slowerText(activity.slower);
  const connections = [...(activity?.connections ?? [])].sort((a, b) => a.side.localeCompare(b.side) || a.id - b.id);

  return (
    <section aria-label="Details" className="flex max-h-[50%] shrink-0 flex-col border-t border-(--c-292d36) bg-(--c-14171d) text-xs">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-9 shrink-0 items-center gap-3 px-4 text-left hover:bg-white/5">
        {open ? <ChevronDown size={13} className="text-gray-500" /> : <ChevronUp size={13} className="text-gray-500" />}
        <span className="font-semibold text-gray-200">Details</span>
        {activity && <span className="tabular-nums text-gray-500">{openText(activity.source.open + activity.target.open)}</span>}
        <span className="min-w-0 flex-1 truncate text-right text-gray-400">{activity?.step ?? slower}</span>
      </button>
      {open && (
        <div className="min-h-0 overflow-y-auto px-4 pb-3">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 py-2 md:grid-cols-4">
            {copies && <Side label="Source connections" name={run.sourceName} side={activity?.source} peak={stats?.peakSource} />}
            <Side label="Target connections" name={run.targetName} side={activity?.target} peak={stats?.peakTarget} />
            {copies && stats && <Figure label="Data read" value={`about ${bytesText(stats.bytes)}`} detail={run.activeMs > 0 ? `${bytesText((stats.bytes / run.activeMs) * 1000)} per second` : undefined} />}
            {copies && stats && <Figure label="Batches" value={countText(stats.batches)} detail={stats.batches > 0 ? `about ${countText(Math.round(stats.rowsRead / stats.batches))} rows each` : undefined} />}
            {!updating && activity && <Figure label="Rows on the way" value={countText(onTheWay)} detail="read, not yet written" />}
            {activity?.parts && <Figure label="Parts of the table" value={`${countText(activity.parts.done)} / ${countText(activity.parts.total)}`} detail="done" />}
            {stats && <Figure label="Written again" value={countText(stats.retries)} detail="after a lock or deadlock" warn={stats.retries > 0} />}
            {updating && definition.update && <Figure label="Rows looked at per transaction" value={countText(definition.update.rowsPerPart)} detail={definition.update.skipSame ? 'equal rows are left alone' : 'equal rows are written too'} />}
            {copies && <Figure label="Settings" value={`${activity?.parallel ?? parallel} parallel`} title={activity && activity.parallel < parallel ? `${parallel} were chosen, but a limit in the settings of the connection, or the target, allows fewer.` : undefined} detail={`${activity && activity.parallel < parallel ? `${parallel} chosen, ` : ''}${countText(batchRows)} rows per commit${rowsPerSecond > 0 ? `, at most ${countText(rowsPerSecond)} rows/s` : ''}`} />}
          </dl>
          {!updating && stats && stats.rowsRead > 0 && <Speeds run={run} stats={stats} />}
          {connections.length > 0 && (
            <table className="mt-3 w-full table-fixed text-left">
              <thead className="text-[10px] text-gray-500">
                <tr>
                  <th className="w-20 py-1 font-medium">Side</th>
                  <th className="w-28 font-medium" title="Number of the session in the database, for its administrator">Session</th>
                  <th className="font-medium">Table</th>
                  <th className="w-52 font-medium">Doing</th>
                  <th className="w-20 text-right font-medium">For</th>
                  <th className="w-28 text-right font-medium">Rows</th>
                </tr>
              </thead>
              <tbody className="tabular-nums text-gray-300">
                {connections.map((connection) => (
                  <tr key={connection.id} className="border-t border-(--c-252a33)">
                    <td className="py-1">{connection.side === 'source' ? 'Source' : 'Target'}</td>
                    <td className="truncate font-mono text-[11px] text-gray-400">{connection.session ?? '–'}</td>
                    <td className="truncate pr-3">{connection.table}</td>
                    <td className={DOING[connection.state][1]}>{DOING[connection.state][0]}</td>
                    <td className="text-right text-gray-500">{connection.sinceMs < 1000 ? '< 1 s' : durationText(connection.sinceMs)}</td>
                    <td className="text-right">{countText(connection.rows)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}

/** Reading and writing side by side. */
function Speeds({ run, stats }: { run: MigrationRun; stats: MigrationStats }) {
  const live = run.activity !== null;
  const cell = 'text-right';
  return (
    <table className="mt-1 w-full table-fixed text-left">
      <thead className="text-[10px] text-gray-500">
        <tr>
          <th className="w-20 py-1 font-medium">Speed</th>
          {live && <th className={`${cell} font-medium`} title="Over about the last ten seconds, all connections together">Now</th>}
          {live && <th className={`${cell} font-medium`} title="About what this side could do if it never waited for the other one. A dash: it hardly waits, so this is its full speed.">Without waiting</th>}
          <th className={`${cell} font-medium`} title="Over the whole run, with creating indexes and counting">Average</th>
          <th className={`${cell} font-medium`} title="Approximate size of the rows; the network may carry more or less">Data</th>
          <th className={`${cell} font-medium`} title="Average time one connection takes for one batch, with the network">Per batch</th>
          {live && <th className={`${cell} font-medium`} title="Share of the time its connections work instead of waiting">Busy</th>}
        </tr>
      </thead>
      <tbody className="tabular-nums text-gray-300">
        {(['source', 'target'] as const).map((side) => {
          const speed = sideSpeed(run, stats, side);
          const busy = run.activity?.[side].busy ?? null;
          const rows = (value: number | null) => (value === null ? '–' : `${countText(value)} rows/s`);
          return (
            <tr key={side} className="border-t border-(--c-252a33)">
              <td className={`py-1 ${side === 'source' ? 'text-blue-400' : 'text-emerald-400'}`}>{side === 'source' ? 'Reading' : 'Writing'}</td>
              {live && <td className={`${cell} font-semibold text-gray-100`}>{rows(speed.now)}</td>}
              {live && <td className={cell}>{rows(speed.possible)}</td>}
              <td className={cell}>{rows(speed.average)}</td>
              <td className={cell}>{bytesText(speed.bytesPerSecond)}/s</td>
              <td className={cell}>{speed.batchMs === null ? '–' : `${countText(Math.round(speed.batchMs))} ms`}</td>
              {live && <td className={cell}>{busy === null ? '–' : `${Math.round(busy * 100)}%`}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Side({ label, name, side, peak }: { label: string; name: string; side: MigrationSide | undefined; peak: number | undefined }) {
  const limit = side?.limit ?? null;
  const details = [
    ...(side && peak !== undefined ? [`at most ${peak} so far`] : []),
    ...(limit !== null ? [`${limit} allowed per user`] : []),
  ];
  return (
    <Figure
      label={label}
      value={side ? `${side.open} open` : `at most ${peak ?? 0}`}
      detail={side ? details.join(' · ') : undefined}
      warn={limit !== null && side!.open + side!.others > limit}
      title={`${name}${limit !== null ? `. The database allows this user ${limit} sessions. The explorer and query tabs of the app can use ${side!.others} more, and other programs count too.` : ''}`}
    />
  );
}

function Figure({ label, value, detail, warn, title }: { label: string; value: string; detail?: string; warn?: boolean; title?: string }) {
  return (
    <div title={title} className="min-w-0">
      <dt className="text-[10px] text-gray-500">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums text-gray-100">{value}</dd>
      {detail && <dd className={`text-[11px] ${warn ? 'text-amber-400' : 'text-gray-500'}`}>{detail}</dd>}
    </div>
  );
}
