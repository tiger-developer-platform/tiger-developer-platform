import type { LoadRunSummary } from '@tiger-developer-platform/contracts';
import { failedRate, runOutcome } from '@tiger-developer-platform/http-engine/load-report';
import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Loader2, Trash2 } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { loadApi } from '../api';
import { formatSeconds } from '../lib/format';
import MetricLabel from './MetricLabel';

interface SavedLoadRunsProps {
  planId: string | null;
  /** The run shown in Results. */
  viewedId: string | null;
  onShow: (runId: string, section: 'results' | 'requests') => void;
}

const ms = (value: number) => `${Math.round(value)} ms`;

/** Rows of the comparison: label, value of a run, whether lower is better. */
const COMPARED: Array<[string, (run: LoadRunSummary) => number, (value: number) => string, boolean]> = [
  ['Requests', (run) => run.totals.count, (value) => value.toLocaleString(), false],
  ['Throughput', (run) => run.rps, (value) => `${value.toFixed(1)}/s`, false],
  ['Failed', (run) => failedRate(run.totals), (value) => `${value.toFixed(2)}%`, true],
  ['Average', (run) => run.totals.avg, ms, true],
  ['Median', (run) => run.totals.p50, ms, true],
  ['90% under', (run) => run.totals.p90, ms, true],
  ['95% under', (run) => run.totals.p95, ms, true],
  ['99% under', (run) => run.totals.p99, ms, true],
  ['Slowest', (run) => run.totals.max, ms, true],
  ['Peak users', (run) => run.peakUsers, (value) => String(value), false],
];

function Comparison({ base, other }: { base: LoadRunSummary; other: LoadRunSummary }) {
  const when = (run: LoadRunSummary) => new Date(run.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <section aria-label="Comparison" className="mt-4">
      <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-(--c-737d8d)">Comparison</h3>
      <table className="w-full max-w-[640px] text-xs" style={{ fontVariantNumeric: 'tabular-nums' }}>
        <thead className="text-[11px] text-(--c-858d9b)">
          <tr>
            <th className="px-2 py-1 text-left font-medium" />
            <th className="px-2 py-1 text-right font-medium">{when(base)}</th>
            <th className="px-2 py-1 text-right font-medium">{when(other)}</th>
            <th className="px-2 py-1 text-right font-medium">Change</th>
          </tr>
        </thead>
        <tbody>
          {COMPARED.map(([label, read, format, lowerIsBetter]) => {
            const before = read(base);
            const after = read(other);
            const change = before ? ((after - before) / before) * 100 : after ? Infinity : 0;
            const better = Math.abs(change) < 1 ? null : lowerIsBetter ? change < 0 : change > 0;
            return (
              <tr key={label} className="border-t border-(--c-1c2029) text-(--c-d1d5db)">
                <td className="px-2 py-1 text-(--c-9ca3af)">
                  <MetricLabel label={label} />
                </td>
                <td className="px-2 py-1 text-right">{format(before)}</td>
                <td className="px-2 py-1 text-right">{format(after)}</td>
                <td className={`px-2 py-1 text-right ${better === null ? 'text-(--c-737d8d)' : better ? 'text-emerald-300' : 'text-red-300'}`}>
                  {better === null ? '≈' : better ? '▲ ' : '▼ '}
                  {Number.isFinite(change) ? `${change > 0 ? '+' : ''}${change.toFixed(1)}%` : 'new'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-1.5 text-[11px] text-(--c-626b7a)">▲ better, ▼ worse than the older run; ≈ under 1%.</p>
    </section>
  );
}

/** Saved runs of a plan (the latest 30), to show again or compare two of them. */
export default function SavedLoadRuns({ planId, viewedId, onShow }: SavedLoadRunsProps) {
  const [runs, setRuns] = useState<LoadRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const reload = useCallback(async () => {
    if (!planId) return;
    try {
      setRuns(await loadApi.planRuns(planId));
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'Saved runs could not be loaded.'));
    }
  }, [planId]);

  useEffect(() => {
    if (!planId) return;
    let live = true;
    loadApi
      .planRuns(planId)
      .then((loaded) => live && setRuns(loaded))
      .catch((failure: unknown) => live && setError(errorMessage(failure, 'Saved runs could not be loaded.')));
    return () => {
      live = false;
    };
  }, [planId]);

  if (!planId) return <p className="p-6 text-center text-xs text-(--c-626b7a)">Save the load test to keep its runs.</p>;
  if (error) return <p className="p-6 text-center text-xs text-red-300">{error}</p>;
  if (!runs)
    return (
      <div className="flex justify-center p-6">
        <Loader2 size={16} className="animate-spin text-(--c-626b7a)" />
      </div>
    );
  if (!runs.length) return <p className="p-6 text-center text-xs text-(--c-626b7a)">No saved runs yet. Finished runs are kept here (the latest 30).</p>;

  const picked = selected.map((id) => runs.find((run) => run.id === id)).filter((run): run is LoadRunSummary => Boolean(run));
  // The older run is the base of the comparison.
  const [base, other] = [...picked].sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  return (
    <div className="h-full overflow-auto p-4">
      <p className="mb-2 text-[11px] text-(--c-626b7a)">Click a run to see its results, or Requests to see each request and response. Tick two runs to compare them.</p>
      <table className="w-full max-w-[1100px] text-xs" style={{ fontVariantNumeric: 'tabular-nums' }}>
        <thead className="text-[11px] text-(--c-858d9b)">
          <tr>
            {['', 'Started', 'Result', 'Duration', 'Users', 'Requests', 'Throughput', 'Failed', '95% under', ''].map((heading, index) => (
              <th key={index} className={`px-2 py-1.5 font-medium ${index >= 3 && index <= 8 ? 'text-right' : 'text-left'}`}>
                <MetricLabel label={heading} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => {
            const outcome = runOutcome(run);
            const checked = selected.includes(run.id);
            return (
              <tr
                key={run.id}
                onClick={() => onShow(run.id, 'results')}
                className={`cursor-pointer border-t border-(--c-1c2029) text-(--c-d1d5db) hover:bg-(--c-1a1e27) ${run.id === viewedId ? 'bg-blue-500/10' : ''}`}
              >
                <td className="px-2 py-1.5" onClick={(event) => event.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label="Compare"
                    checked={checked}
                    onChange={(event) => setSelected((previous) => (event.target.checked ? [...previous, run.id].slice(-2) : previous.filter((id) => id !== run.id)))}
                    className="accent-blue-500"
                  />
                </td>
                <td className="px-2 py-1.5">{new Date(run.startedAt).toLocaleString()}</td>
                <td className={`px-2 py-1.5 ${outcome.tone === 'good' ? 'text-emerald-300' : outcome.tone === 'warn' ? 'text-amber-300' : 'text-red-300'}`}>
                  {outcome.label}
                </td>
                <td className="px-2 py-1.5 text-right">{formatSeconds(run.durationMs / 1000)}</td>
                <td className="px-2 py-1.5 text-right">{run.peakUsers}</td>
                <td className="px-2 py-1.5 text-right">{run.totals.count.toLocaleString()}</td>
                <td className="px-2 py-1.5 text-right">{run.rps.toFixed(1)}/s</td>
                <td className="px-2 py-1.5 text-right">{failedRate(run.totals).toFixed(2)}%</td>
                <td className="px-2 py-1.5 text-right">{ms(run.totals.p95)}</td>
                <td className="whitespace-nowrap px-2 py-1.5 text-right" onClick={(event) => event.stopPropagation()}>
                  <button type="button" onClick={() => onShow(run.id, 'requests')} className="mr-2 rounded px-1.5 py-0.5 text-[11px] text-blue-400 hover:bg-(--c-2b303b)">
                    Requests
                  </button>
                  <button
                    type="button"
                    title="Delete the run"
                    aria-label="Delete the run"
                    className="rounded p-0.5 text-(--c-626b7a) hover:bg-(--c-2b303b) hover:text-white"
                    onClick={async () => {
                      if (!(await confirmDialog({ message: 'Delete this saved run?', confirmLabel: 'Delete', danger: true }))) return;
                      try {
                        await loadApi.deleteRun(planId, run.id);
                      } catch (failure) {
                        setError(errorMessage(failure, 'The run could not be deleted.'));
                      }
                      setSelected((previous) => previous.filter((id) => id !== run.id));
                      await reload();
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {base && other && <Comparison base={base} other={other} />}
    </div>
  );
}
