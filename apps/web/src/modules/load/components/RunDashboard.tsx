import type { LoadRunDetail } from '@tiger-developer-platform/contracts';
import { metricUnit, peakUsers, profileSeconds } from '@tiger-developer-platform/http-engine/load';
import { failedRate, loadHtmlReport, loadJunitReport, loadReportFileName, runOutcome } from '@tiger-developer-platform/http-engine/load-report';
import { useMemo, useState } from 'react';

import { attachToChat } from '../../../core/ai/chatLink';
import { chatPrompts, DEFAULT_PROMPTS } from '../../../core/ai/prompts';
import { AlertTriangle, CheckCircle2, CircleX, Download, Loader2, Sparkles, Square } from '../../../core/icons';
import { downloadText } from '../../../core/lib/download';
import { openItem } from '../../../core/lib/openItem';
import { loadRunAttachment } from '../lib/aiReport';
import { formatMs as ms, formatSeconds } from '../lib/format';
import LoadChart from './LoadChart';
import MetricLabel from './MetricLabel';

function StatusBanner({ run }: { run: LoadRunDetail }) {
  const running = run.status === 'running';
  const outcome = runOutcome(run);
  const elapsed = running ? (run.points[run.points.length - 1]?.second ?? 0) : run.durationMs / 1000;
  const total = profileSeconds(run.config.profile);
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {running ? (
        <Loader2 size={14} className="animate-spin text-blue-400" />
      ) : outcome.tone === 'good' ? (
        <CheckCircle2 size={14} className="text-emerald-400" />
      ) : run.status === 'stopped' ? (
        <Square size={13} className="text-amber-300" />
      ) : outcome.tone === 'warn' ? (
        <AlertTriangle size={14} className="text-amber-300" />
      ) : (
        <CircleX size={14} className="text-red-400" />
      )}
      <span className="font-semibold text-(--c-e5e7eb)">{outcome.label}</span>
      <span className="text-(--c-737d8d)">
        {run.scenarioName}
        {run.environmentName ? ` · ${run.environmentName}` : ''} · {new Date(run.startedAt).toLocaleString()}
      </span>
      <span className="text-(--c-737d8d)" style={{ fontVariantNumeric: 'tabular-nums' }}>
        · {formatSeconds(elapsed)}
        {running ? ` of ${formatSeconds(total)}` : ''}
      </span>
      {running && (
        <span className="h-1 w-40 overflow-hidden rounded-full bg-(--c-252a34)" aria-hidden>
          <span className="block h-full rounded-full bg-blue-500 transition-[width]" style={{ width: `${Math.min(100, (elapsed / Math.max(1, total)) * 100)}%` }} />
        </span>
      )}
      {run.error && <span className="text-red-300">{run.error}</span>}
    </div>
  );
}

function Tile({ label, value, hint, tone, totals }: { label: string; value: string; hint?: string; tone?: 'bad'; totals?: LoadRunDetail['totals'] }) {
  return (
    <div className="min-w-[118px] flex-1 rounded-md border border-(--c-252a33) bg-(--c-14171d) px-3 py-2">
      <div className="text-[11px] text-(--c-858d9b)">
        <MetricLabel label={label} totals={totals} />
      </div>
      <div className={`text-lg font-semibold ${tone === 'bad' ? 'text-red-300' : 'text-(--c-e5e7eb)'}`}>{value}</div>
      {hint && <div className="text-[10.5px] text-(--c-626b7a)">{hint}</div>}
    </div>
  );
}

/** The user's own version of the prompt, when they changed it. */
const interpretPrompt = () => [...chatPrompts(), ...DEFAULT_PROMPTS].find((prompt) => prompt.topic === 'load')?.text;

/** Live and saved results of a run: totals, thresholds, timeline, steps and errors. */
export default function RunDashboard({ run, requestOf }: { run: LoadRunDetail; requestOf: (stepId: string) => string | null }) {
  const [table, setTable] = useState(false);
  const totals = run.totals;
  const running = run.status === 'running';
  const x = useMemo(() => run.points.map((point) => point.second), [run.points]);
  const failedPercent = failedRate(totals);
  /** "412 ms", "2.5%", "38/s": a threshold's value with its metric's unit. */
  const withUnit = (id: string, value: number) => {
    const metric = run.config.thresholds.find((item) => item.id === id)?.metric;
    const unit = metric ? metricUnit(metric) : '';
    const rounded = Math.round(value * 100) / 100;
    return unit === 'ms' ? `${rounded} ms` : `${rounded}${unit}`;
  };
  const recentRps = running && run.points.length ? run.points[run.points.length - 1].requests : null;

  return (
    <div className="h-full overflow-auto p-4">
      <div className="grid max-w-[1200px] gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBanner run={run} />
          <span className="flex-1" />
          {!running && (
            <>
              <button
                type="button"
                onClick={() => attachToChat(loadRunAttachment(run), interpretPrompt())}
                title="Puts the results into the AI chat; nothing is sent yet"
                className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-white"
              >
                <Sparkles size={12} />
                Interpret with AI
              </button>
              <button
                type="button"
                onClick={() => downloadText(loadReportFileName(run, 'html'), loadHtmlReport(run), 'text/html')}
                className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-white"
              >
                <Download size={12} />
                HTML report
              </button>
              <button
                type="button"
                onClick={() => downloadText(loadReportFileName(run, 'xml'), loadJunitReport(run), 'application/xml')}
                className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-white"
              >
                <Download size={12} />
                JUnit XML
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Tile label="Requests" value={totals.count.toLocaleString()} hint={`${run.iterations.toLocaleString()} iterations`} />
          <Tile label="Throughput" value={`${(recentRps ?? run.rps).toFixed(1)}/s`} hint={running ? 'last second' : 'over the run'} />
          <Tile label="Failed" value={`${failedPercent.toFixed(failedPercent && failedPercent < 1 ? 2 : 1)}%`} hint={`${(totals.count - totals.failed).toLocaleString()} of ${totals.count.toLocaleString()} succeeded`} tone={totals.failed ? 'bad' : undefined} />
          <Tile label="Average" value={ms(totals.avg)} hint={`min ${ms(totals.min)}`} />
          <Tile label="p95 time" value={ms(totals.p95)} hint={`99% under ${ms(totals.p99)}`} totals={totals} />
          <Tile label="Slowest" value={ms(totals.max)} />
          <Tile label="Users" value={String(running ? (run.points[run.points.length - 1]?.users ?? 0) : run.peakUsers)} hint={`peak ${run.peakUsers} of ${peakUsers(run.config.profile)}`} />
        </div>

        {run.thresholds.length > 0 && (
          <section aria-label="Thresholds">
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-(--c-737d8d)">Thresholds{running ? ' (at the end)' : ''}</h3>
            <ul className="grid gap-1">
              {run.thresholds.map((threshold) => (
                <li key={threshold.id} className="flex items-center gap-2 text-xs">
                  {threshold.passed ? <CheckCircle2 size={13} className="text-emerald-400" /> : <CircleX size={13} className="text-red-400" />}
                  <span className={threshold.passed ? 'text-(--c-9ca3af)' : 'text-red-300'}>{threshold.passed ? 'Passed' : 'Failed'}</span>
                  <span className="text-(--c-d1d5db)">{threshold.label}</span>
                  <span className="text-(--c-737d8d)" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    · got {threshold.actual === null ? 'no value' : withUnit(threshold.id, threshold.actual)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section aria-label="Timeline" className="grid gap-4">
          <div className="flex items-center gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-(--c-737d8d)">Timeline</h3>
            <span className="flex-1" />
            <button type="button" onClick={() => setTable((value) => !value)} className="rounded px-1.5 py-0.5 text-[11px] text-blue-400 hover:bg-(--c-252a34)">
              {table ? 'Show charts' : 'Show as table'}
            </button>
          </div>
          {table ? (
            <div className="max-h-[420px] overflow-auto rounded border border-(--c-252a33)">
              <table className="w-full text-xs" style={{ fontVariantNumeric: 'tabular-nums' }}>
                <thead className="sticky top-0 bg-(--c-171a21) text-[11px] text-(--c-858d9b)">
                  <tr>
                    {['Time', 'Users', 'Requests', 'Failed', 'Average', 'Median', '95% under', '99% under'].map((heading) => (
                      <th key={heading} className="px-2 py-1.5 text-right font-medium first:text-left">
                        <MetricLabel label={heading} totals={totals} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {run.points.map((point) => (
                    <tr key={point.second} className="border-t border-(--c-1c2029) text-(--c-d1d5db)">
                      <td className="px-2 py-1">{formatSeconds(point.second)}</td>
                      <td className="px-2 py-1 text-right">{point.users}</td>
                      <td className="px-2 py-1 text-right">{point.requests}</td>
                      <td className={`px-2 py-1 text-right ${point.failed ? 'text-red-300' : ''}`}>{point.failed}</td>
                      <td className="px-2 py-1 text-right">{ms(point.avg)}</td>
                      <td className="px-2 py-1 text-right">{ms(point.p50)}</td>
                      <td className="px-2 py-1 text-right">{ms(point.p95)}</td>
                      <td className="px-2 py-1 text-right">{ms(point.p99)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid gap-4 xl:grid-cols-2">
              <LoadChart
                title="Throughput (per second)"
                x={x}
                unit="/s"
                empty="Waiting for the first second…"
                series={[
                  { id: 'requests', label: 'Requests', color: 'var(--series-1)', values: run.points.map((point) => point.requests) },
                  { id: 'failed', label: 'Failed', color: 'var(--status-critical)', values: run.points.map((point) => point.failed) },
                ]}
              />
              <LoadChart
                title="Response time"
                x={x}
                unit="ms"
                empty="Waiting for the first second…"
                series={[
                  { id: 'avg', label: 'Average', color: 'var(--series-1)', values: run.points.map((point) => (point.requests ? point.avg : null)) },
                  { id: 'p95', label: '95% under', color: 'var(--series-2)', values: run.points.map((point) => (point.requests ? point.p95 : null)) },
                  { id: 'p99', label: '99% under', color: 'var(--series-3)', values: run.points.map((point) => (point.requests ? point.p99 : null)) },
                ]}
              />
              <LoadChart
                className="xl:col-span-2"
                title="Virtual users"
                x={x}
                unit=""
                area
                empty="Waiting for the first second…"
                series={[{ id: 'users', label: 'Users', color: 'var(--series-1)', values: run.points.map((point) => point.users) }]}
              />
            </div>
          )}
        </section>

        <section aria-label="Steps">
          <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-(--c-737d8d)">Steps</h3>
          <div className="overflow-auto rounded border border-(--c-252a33)">
            <table className="w-full text-xs" style={{ fontVariantNumeric: 'tabular-nums' }}>
              <thead className="bg-(--c-171a21) text-[11px] text-(--c-858d9b)">
                <tr>
                  {['Step', 'Requests', 'Failed', 'Average', 'Median', '90% under', '95% under', '99% under', 'Slowest', 'Statuses'].map((heading) => (
                    <th key={heading} className="px-2 py-1.5 text-right font-medium first:text-left last:text-left">
                      <MetricLabel label={heading} totals={totals} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {run.steps.map((step) => {
                  const nodeId = requestOf(step.stepId);
                  return (
                  <tr key={step.stepId} className="border-t border-(--c-1c2029) text-(--c-d1d5db)">
                    <td className="max-w-[280px] px-2 py-1.5">
                      {nodeId ? (
                        <button type="button" title="Open the request in the HTTP client" onClick={() => openItem('http:request', nodeId)} className="block max-w-full truncate text-left hover:text-blue-400 hover:underline">
                          {step.name}
                        </button>
                      ) : (
                        <div className="truncate" title={step.name}>
                          {step.name}
                        </div>
                      )}
                      <div className="truncate text-[10.5px] text-(--c-626b7a)">{step.location}</div>
                    </td>
                    <td className="px-2 py-1.5 text-right">{step.count.toLocaleString()}</td>
                    <td className={`px-2 py-1.5 text-right ${step.failed ? 'text-red-300' : ''}`}>
                      {step.failed.toLocaleString()} <span className="text-(--c-626b7a)">({failedRate(step).toFixed(1)}%)</span>
                    </td>
                    <td className="px-2 py-1.5 text-right">{ms(step.avg)}</td>
                    <td className="px-2 py-1.5 text-right">{ms(step.p50)}</td>
                    <td className="px-2 py-1.5 text-right">{ms(step.p90)}</td>
                    <td className="px-2 py-1.5 text-right">{ms(step.p95)}</td>
                    <td className="px-2 py-1.5 text-right">{ms(step.p99)}</td>
                    <td className="px-2 py-1.5 text-right">{ms(step.max)}</td>
                    <td className="px-2 py-1.5 text-(--c-9ca3af)">
                      {Object.entries(step.statuses)
                        .sort((a, b) => b[1] - a[1])
                        .map(([status, count]) => `${status} × ${count.toLocaleString()}`)
                        .join(', ') || '–'}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            {run.steps.length === 0 && <p className="p-3 text-center text-xs text-(--c-626b7a)">No request finished yet.</p>}
          </div>
        </section>

        {run.issues.length > 0 && (
          <section aria-label="Errors and failed checks">
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-(--c-737d8d)">Errors and failed checks</h3>
            <ul className="grid gap-1 text-xs">
              {run.issues.map((issue, index) => (
                <li key={index} className="flex items-start gap-2">
                  <AlertTriangle size={13} className="mt-0.5 shrink-0 text-red-400" />
                  <span className="shrink-0 text-(--c-d1d5db)">{issue.stepName}</span>
                  <span className="min-w-0 flex-1 break-words font-mono text-[11px] text-red-300/90">{issue.message}</span>
                  <span className="shrink-0 text-(--c-737d8d)" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    × {issue.count.toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
