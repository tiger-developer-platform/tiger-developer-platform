import { useEffect, useRef, useState } from 'react';
import type { MigrationDefinition, MigrationRun, MigrationTableProgress } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import { ChevronDown, ChevronLeft, ChevronRight, Play, Square, Undo2 } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { migrationsApi } from '../api';
import { aboutText, countText, durationText, remainingMs, runFraction } from '../lib/migration';
import RunDetails from './RunDetails';
import { RunStatus } from './RunStatus';

const POLL_MS = 1000;

interface MigrationRunViewProps {
  runId: string;
  active: boolean;
  onBack: () => void;
  onUseAgain: (definition: MigrationDefinition) => void;
  onOpenTable: (connectionId: string, schema: string, table: string) => void;
  onOpenRun: (run: MigrationRun) => void;
  /** The run began or ended, or was changed. */
  onRunChanged: () => void;
}

/** A migration while it runs, and its result. */
export default function MigrationRunView({ runId, active, onBack, onUseAgain, onOpenTable, onOpenRun, onRunChanged }: MigrationRunViewProps) {
  const [run, setRun] = useState<MigrationRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const going = run === null || run.status === 'running' || run.status === 'stopping';

  useEffect(() => {
    if (!active || !going) return;
    let cancelled = false;
    let timer = 0;
    const load = async () => {
      try {
        const next = await migrationsApi.run(runId);
        if (cancelled) return;
        setRun(next);
        setError(null);
      } catch (loadError) {
        if (cancelled) return;
        setError(errorMessage(loadError, 'The migration could not be loaded.'));
      }
      timer = window.setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [runId, active, going]);

  const ended = run !== null && !going;
  const wasGoing = useRef(false);
  const changed = useRef(onRunChanged);
  useEffect(() => {
    changed.current = onRunChanged;
  });
  useEffect(() => {
    if (ended && wasGoing.current) changed.current();
    wasGoing.current = run !== null && !ended;
  }, [run, ended]);

  const act = async (action: (id: string) => Promise<MigrationRun>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      setRun(await action(runId));
    } catch (actionError) {
      setError(errorMessage(actionError, failure));
    } finally {
      setBusy(false);
    }
  };

  /** Puts the old values back, in a run of its own. */
  const undo = async () => {
    const { target, tables } = run!.definition;
    if (!(await confirmDialog({ title: 'Undo Update', message: `Put the old values back in ${tables[0].target} (${run!.targetName})?\n\nRows that were changed by others since then get the values from before the update too. ${target.schema}.${run!.oldValues} stays, so that it can be done again.`, confirmLabel: 'Put back', danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      onOpenRun(await migrationsApi.undo(runId));
      onRunChanged();
    } catch (undoError) {
      setError(errorMessage(undoError, 'The old values could not be put back.'));
    } finally {
      setBusy(false);
    }
  };
  const dropOldValues = async () => {
    if (!(await confirmDialog({ title: 'Drop Old Values', message: `Drop ${run!.definition.target.schema}.${run!.oldValues} in ${run!.targetName}?\n\nIt has the values from before the update. Without it the update can no longer be undone.`, confirmLabel: 'Drop', danger: true }))) return;
    await act(migrationsApi.dropOldValues, 'The table could not be dropped.');
  };

  if (!run) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-(--c-111318) text-xs text-gray-500">
        {error ?? 'Loading…'}
        {error && (
          <button type="button" onClick={onBack} className="text-blue-400 hover:text-blue-300">New migration</button>
        )}
      </div>
    );
  }

  const fraction = run.status === 'done' ? 1 : runFraction(run.progress);
  const left = remainingMs(run);
  const seconds = run.activeMs / 1000;
  // A single second says little: batches are committed in steps.
  const recent = run.timeline.slice(-5);
  const now = recent.length ? recent.reduce((sum, value) => sum + value, 0) / recent.length : undefined;
  const rejected = run.progress.reduce((sum, table) => sum + table.rejected, 0);
  const canResume = !going && run.progress.some((table) => table.status !== 'done' && table.resumable);
  const updating = run.kind === 'update';
  const finished = run.progress.filter((table) => table.status === 'done').length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318)">
      <div className="flex shrink-0 items-center gap-3 border-b border-(--c-292d36) bg-(--c-14171d) px-4 py-3">
        <button type="button" onClick={onBack} title={going ? 'New migration; this one goes on' : 'New migration'} aria-label="New migration" className="rounded p-1 text-gray-500 hover:bg-white/5 hover:text-white">
          <ChevronLeft size={15} />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-gray-100">
            <span className="truncate">{run.name}</span>
            <RunStatus status={run.status} />
          </div>
          <p className="truncate text-[11px] text-gray-500">{updating ? 'Update' : 'Insert'} · {run.sourceName} → {run.targetName} · {new Date(run.startedAt).toLocaleString()}{run.imported && ' · from a file'}</p>
        </div>
        {run.status === 'running' && (
          <button type="button" disabled={busy} onClick={() => void act(migrationsApi.stop, 'The migration could not be stopped.')} title={updating ? 'Finished transactions stay, the present one is undone; it can go on later' : 'Rows that were copied stay; it can go on later'} className="flex h-8 items-center gap-1.5 rounded-md border border-(--c-303541) px-3 text-xs text-gray-200 hover:bg-white/5 disabled:opacity-50">
            <Square size={12} /> Stop
          </button>
        )}
        {!going && (
          <button type="button" onClick={() => onUseAgain(run.definition)} title="New migration with these settings" className="flex h-8 items-center gap-1.5 rounded-md border border-(--c-303541) px-3 text-xs text-gray-200 hover:bg-white/5">
            <Undo2 size={12} /> Use again
          </button>
        )}
        {canResume && (
          <button type="button" disabled={busy} onClick={() => void act(migrationsApi.resume, 'The migration could not go on.')} className="flex h-8 items-center gap-1.5 rounded-md bg-blue-600 px-4 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">
            <Play size={12} /> Go on
          </button>
        )}
      </div>

      {error && <p className="shrink-0 border-b border-(--c-292d36) px-4 py-2 text-xs text-red-400">{error}</p>}
      {!going && run.oldValues && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-(--c-292d36) px-4 py-2 text-xs text-gray-400">
          <span className="min-w-0 flex-1">The old values are in <span className="font-mono text-gray-200">{run.definition.target.schema}.{run.oldValues}</span>.</span>
          <button type="button" disabled={busy} onClick={() => void undo()} className="flex h-7 items-center gap-1.5 rounded-md border border-(--c-303541) px-3 text-gray-200 hover:bg-white/5 disabled:opacity-50"><Undo2 size={12} /> Undo the update…</button>
          <button type="button" disabled={busy} onClick={() => void dropOldValues()} className="h-7 rounded-md px-2 text-gray-400 hover:text-red-400 disabled:opacity-50">Drop them…</button>
        </div>
      )}

      <div className="flex shrink-0 items-stretch gap-6 border-b border-(--c-292d36) px-5 py-4">
        <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-3 lg:grid-cols-4">
          <Fact label={updating ? 'Rows changed' : 'Rows copied'} value={countText(run.rows)} />
          <Fact label={going ? 'Rows per second' : 'Average per second'} detail={updating && going ? 'counted when a transaction ends' : undefined} value={updating && going && !now ? '–' : countText(Math.round(going && now !== undefined ? now : seconds > 0 ? run.rows / seconds : 0))} />
          <Fact label="Time" value={durationText(run.activeMs)} detail={left !== null ? `about ${durationText(left)} left` : undefined} />
          {updating && <Fact label="Method" value={run.progress[0]?.method === 'work' ? 'Work table' : 'In the database'} detail={run.progress[0]?.method === 'work' ? 'the source is copied to the target first' : 'both tables are joined there'} />}
          {!updating && <Fact label="Tables" value={`${finished} / ${run.tables}`} detail={rejected ? `${countText(rejected)} rows rejected` : undefined} warn={rejected > 0} />}
        </div>
        {!updating && <Speed values={run.timeline} />}
      </div>
      <Bar fraction={fraction} running={going} failed={run.status === 'failed'} />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {run.progress.map((table, index) => (
          <TableProgress
            key={table.id}
            table={table}
            updating={updating}
            imported={run.imported}
            onOpen={() => onOpenTable(run.definition.target.connectionId, run.definition.target.schema, run.definition.tables[index].target)}
          />
        ))}
      </div>
      <RunDetails run={run} />
    </div>
  );
}

function Fact({ label, value, detail, warn }: { label: string; value: string; detail?: string; warn?: boolean }) {
  return (
    <div>
      <div className="text-[10px] font-semibold tracking-wider text-gray-500">{label.toUpperCase()}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums text-gray-100">{value}</div>
      {detail && <div className={`text-[11px] ${warn ? 'text-amber-400' : 'text-gray-500'}`}>{detail}</div>}
    </div>
  );
}

/** Rows per second over the run. */
function Speed({ values }: { values: number[] }) {
  if (values.length < 3) return null;
  const highest = Math.max(1, ...values);
  const points = values.map((value, index) => `${(index / (values.length - 1)) * 240},${48 - (value / highest) * 44}`);
  return (
    <figure className="hidden shrink-0 md:block">
      <svg viewBox="0 0 240 50" className="h-12 w-60" role="img" aria-label={`Rows per second, at most ${countText(highest)}`}>
        <polygon points={`0,48 ${points.join(' ')} 240,48`} className="fill-blue-500/15" />
        <polyline points={points.join(' ')} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" className="stroke-blue-400" />
      </svg>
      <figcaption className="text-right text-[10px] text-gray-500">peak {aboutText(highest)} rows/s</figcaption>
    </figure>
  );
}

function Bar({ fraction, running, failed, thin }: { fraction: number | null; running: boolean; failed: boolean; thin?: boolean }) {
  return (
    <div role="progressbar" aria-valuenow={fraction === null ? undefined : Math.round(fraction * 100)} className={`${thin ? 'h-1 rounded-full' : 'h-1.5'} shrink-0 overflow-hidden bg-(--c-252a34)`}>
      <div
        className={`h-full transition-[width] duration-700 ${failed ? 'bg-red-500' : fraction === 1 ? 'bg-emerald-500' : 'bg-blue-500'} ${fraction === null && running ? 'animate-pulse' : ''}`}
        style={{ width: `${fraction === null ? (running ? 100 : 0) : Math.max(fraction * 100, 0.5)}%` }}
      />
    </div>
  );
}

function TableProgress({ table, updating, imported, onOpen }: { table: MigrationTableProgress; updating: boolean; imported: boolean; onOpen: () => void }) {
  const notes = table.errors.length + table.warnings.length + (table.error ? 1 : 0);
  const [open, setOpen] = useState<boolean | null>(null);
  const running = ['preparing', 'copying', 'finishing'].includes(table.status);
  const shown = notes > 0 && (open ?? (table.status === 'failed' || (running && table.warnings.length > 0)));
  const fraction = table.status === 'done' ? 1 : table.status === 'waiting' ? 0 : (table.fraction ?? (table.estimatedRows ? Math.min(0.99, table.read / table.estimatedRows) : null));
  const counts = [
    `${countText(table.written)} rows${updating ? ' changed' : ''}`,
    ...(table.skipped ? [`${countText(table.skipped)} were there`] : []),
    ...(table.rejected ? [`${countText(table.rejected)} rejected`] : []),
    ...(!updating && table.status !== 'done' && table.estimatedRows ? [`of about ${aboutText(table.estimatedRows)}`] : []),
    ...(table.sourceCount !== null && table.sourceCount === table.targetCount ? ['counts match'] : []),
  ];
  return (
    <div className="border-b border-(--c-252a33) px-4 py-2.5 text-xs">
      <div className="flex items-center gap-3">
        <button type="button" disabled={notes === 0} onClick={() => setOpen(!shown)} aria-label={shown ? 'Hide messages' : 'Show messages'} className="text-gray-500 disabled:invisible">
          {shown ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        <button type="button" onClick={onOpen} title="Open the target table" className="w-72 truncate text-left text-gray-200 hover:text-blue-300">
          {table.source} <span className="text-gray-500">→</span> {table.target}
        </button>
        <div className="min-w-24 flex-1">
          <Bar thin fraction={fraction} running={running} failed={table.status === 'failed'} />
        </div>
        <span className="w-72 truncate text-right tabular-nums text-gray-400">{counts.join(' · ')}</span>
        <span className="w-28 text-right"><RunStatus status={table.status} updating={updating} /></span>
      </div>
      {shown && (
        <div className="ml-7 mt-2 space-y-1 text-[11px] leading-5">
          {table.error && <p className="whitespace-pre-wrap break-words text-red-400">{table.error}</p>}
          {['failed', 'stopped'].includes(table.status) && !table.resumable && !imported && <p className="text-amber-400">It cannot go on where it stopped, because the target has no key. Use the settings again and empty the table first.</p>}
          {table.warnings.map((warning) => (
            <p key={warning} className="break-words text-amber-400">{warning}</p>
          ))}
          {table.errors.length > 0 && (
            <ul className="max-h-60 overflow-y-auto">
              {table.errors.map((item, index) => (
                <li key={index} className="break-words text-gray-400">
                  <span className="font-mono text-gray-300">{item.row}</span> — {item.message}
                </li>
              ))}
              {table.rejected > table.errors.length && <li className="text-gray-500">and {countText(table.rejected - table.errors.length)} more</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
