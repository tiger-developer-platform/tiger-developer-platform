import type { LoadRunDetail, LoadSample, LoadSamplesPage } from '@tiger-developer-platform/contracts';
import type { SampleResult } from '@tiger-developer-platform/http-engine/load-samples';
import { runOutcome } from '@tiger-developer-platform/http-engine/load-report';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import StepResultDetails from '../../../core/components/StepResultDetails';
import { Check, ChevronDown, ChevronRight, Database, Loader2, X } from '../../../core/icons';
import { METHOD_COLORS, methodShort, statusColor } from '../../../core/lib/methodStyle';
import { loadApi } from '../api';
import { formatMs } from '../lib/format';

const PAGE = 100;

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 });

/** What a request sent and received, loaded when its row is opened. */
function SampleDetails({ runId, number }: { runId: string; number: number }) {
  const [result, setResult] = useState<SampleResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadApi
      .runRequest(runId, number)
      .then((sample) => live && setResult(sample.result as unknown as SampleResult))
      .catch((failure: unknown) => live && setError(errorMessage(failure, 'The request could not be loaded.')));
    return () => {
      live = false;
    };
  }, [runId, number]);

  if (error) return <p className="px-4 py-3 text-xs text-red-300">{error}</p>;
  if (!result)
    return (
      <div className="px-11 py-3">
        <Loader2 size={13} className="animate-spin text-(--c-626b7a)" />
      </div>
    );
  return <StepResultDetails result={result} />;
}

function SampleRow({ runId, sample }: { runId: string; sample: LoadSample }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-(--c-1c2029)">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs hover:bg-(--c-171b24)"
      >
        {sample.failed ? (
          <X size={13} className="shrink-0 text-red-400" aria-label="Failed" />
        ) : (
          <Check size={13} className="shrink-0 text-emerald-400" aria-label="Succeeded" />
        )}
        <span className="w-10 shrink-0 text-right font-mono text-[10.5px] text-(--c-626b7a)">{sample.number}</span>
        <span className="w-[88px] shrink-0 font-mono text-[10.5px] text-(--c-858d9b)">{timeOf(sample.startedAt)}</span>
        <span className="w-24 shrink-0 truncate text-[10.5px] text-(--c-858d9b)" title={`Virtual user ${sample.user}, iteration ${sample.iteration}`}>
          User {sample.user} · #{sample.iteration}
        </span>
        {sample.kind === 'query' ? (
          <Database size={12} className="w-9 shrink-0 text-cyan-400" />
        ) : (
          <span className={`w-9 shrink-0 font-mono text-[10px] font-bold ${sample.method ? METHOD_COLORS[sample.method] : ''}`}>
            {sample.method ? methodShort(sample.method) : ''}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate text-(--c-d5d8df)">
          {sample.name}
          {sample.url && <span className="font-mono text-[11px] text-(--c-626b7a)"> · {sample.url}</span>}
        </span>
        <span
          title={sample.kind === 'query' ? 'Rows returned, or rows changed' : undefined}
          className={`w-12 shrink-0 text-right font-mono text-[11px] font-semibold ${sample.kind === 'query' && sample.status !== null ? 'text-cyan-300' : statusColor(sample.status)}`}
        >
          {sample.status ?? 'ERR'}
        </span>
        <span className="w-16 shrink-0 text-right font-mono text-[11px] text-(--c-858d9b)">{sample.totalMs === null ? '' : formatMs(sample.totalMs)}</span>
        {open ? <ChevronDown size={13} className="shrink-0 text-(--c-626b7a)" /> : <ChevronRight size={13} className="shrink-0 text-(--c-626b7a)" />}
      </button>
      {open && <SampleDetails runId={runId} number={sample.number} />}
    </li>
  );
}

const pagerClass = 'rounded px-2 py-0.5 text-blue-400 hover:bg-(--c-252a34) disabled:cursor-default disabled:text-(--c-4b5563) disabled:hover:bg-transparent';

/** The requests of a finished run one by one, each with what was sent and received. */
export default function RunRequests({ run }: { run: LoadRunDetail }) {
  const [filter, setFilter] = useState<{ stepId: string | null; failed: boolean; offset: number }>({ stepId: null, failed: false, offset: 0 });
  const [page, setPage] = useState<LoadSamplesPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = run.status === 'running';

  useEffect(() => {
    if (running) return;
    let live = true;
    loadApi
      .runRequests(run.id, { ...filter, limit: PAGE })
      .then((loaded) => {
        if (!live) return;
        setPage(loaded);
        setError(null);
      })
      .catch((failure: unknown) => live && setError(errorMessage(failure, 'The requests could not be loaded.')));
    return () => {
      live = false;
    };
  }, [run.id, running, filter]);

  if (running) return <p className="p-6 text-center text-xs text-(--c-626b7a)">The requests are listed here when the run ends.</p>;
  if (error) return <p className="p-6 text-center text-xs text-red-300">{error}</p>;
  if (!page)
    return (
      <div className="flex justify-center p-6">
        <Loader2 size={16} className="animate-spin text-(--c-626b7a)" />
      </div>
    );
  if (!page.kept)
    return (
      <p className="p-6 text-center text-xs text-(--c-626b7a)">
        {run.totals.count ? 'This run was saved without its requests. Run the load test again to see them.' : 'The run sent no request.'}
      </p>
    );

  const last = Math.min(filter.offset + PAGE, page.matched);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-3 border-b border-(--c-252a33) px-3 py-1 text-xs text-(--c-858d9b)">
        <span>
          {runOutcome(run).label} · {new Date(run.startedAt).toLocaleString()}
        </span>
        <select
          aria-label="Step"
          value={filter.stepId ?? ''}
          onChange={(event) => setFilter({ ...filter, stepId: event.target.value || null, offset: 0 })}
          className="h-6 max-w-[240px] cursor-pointer rounded border border-(--c-303541) bg-(--c-171b24) px-1.5 text-(--c-d1d5db) outline-none focus:border-blue-500"
        >
          <option value="">All steps</option>
          {run.steps.map((step) => (
            <option key={step.stepId} value={step.stepId}>
              {step.name}
            </option>
          ))}
        </select>
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            checked={filter.failed}
            onChange={(event) => setFilter({ ...filter, failed: event.target.checked, offset: 0 })}
            className="accent-blue-500"
          />
          Failed only
        </label>
        {page.kept < run.totals.count && (
          <span className="text-amber-300/80" title="A run keeps its first requests, then only failed ones, up to a limit">
            {page.kept.toLocaleString()} of {run.totals.count.toLocaleString()} requests kept
          </span>
        )}
        <span className="flex-1" />
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          {page.matched ? `${(filter.offset + 1).toLocaleString()}–${last.toLocaleString()} of ${page.matched.toLocaleString()}` : '0 requests'}
        </span>
        <button type="button" className={pagerClass} disabled={!filter.offset} onClick={() => setFilter({ ...filter, offset: Math.max(0, filter.offset - PAGE) })}>
          Previous
        </button>
        <button type="button" className={pagerClass} disabled={last >= page.matched} onClick={() => setFilter({ ...filter, offset: filter.offset + PAGE })}>
          Next
        </button>
      </div>
      <ol key={`${filter.stepId}-${filter.failed}-${filter.offset}`} aria-label="Requests of the run" className="min-h-0 flex-1 overflow-auto">
        {page.items.map((sample) => (
          <SampleRow key={sample.number} runId={run.id} sample={sample} />
        ))}
        {!page.items.length && <li className="p-6 text-center text-xs text-(--c-626b7a)">No request matches.</li>}
      </ol>
    </div>
  );
}
