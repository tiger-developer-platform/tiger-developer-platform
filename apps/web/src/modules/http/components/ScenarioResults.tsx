import { useEffect, useMemo, useRef, useState } from 'react';
import type { HttpScenarioRunSummary } from '@tiger-developer-platform/contracts';

import ContextMenu from '../../../core/components/ContextMenu';
import { Check, ChevronDown, ChevronRight, CircleX, Database, Download, Loader2, Play, Timer, X } from '../../../core/icons';
import { formatBytes, formatDuration } from '@tiger-developer-platform/http-engine/request';
import { failedResult, type ScenarioStepResult, type ScenarioSummary } from '@tiger-developer-platform/http-engine/scenario';
import type { ResultQuery } from '@tiger-developer-platform/http-engine/scenario-query';
import { LOG_COLORS, METHOD_COLORS, methodShort, statusColor } from '../../../core/lib/methodStyle';

interface ScenarioResultsProps {
  results: ScenarioStepResult[];
  summary: ScenarioSummary | null;
  running: boolean;
  /** Request and database steps the run will make (for the progress). */
  planned: number;
  /** Saved run shown instead of the tab's own (null: the tab's own). */
  viewedRun: HttpScenarioRunSummary | null;
  runError: string | null;
  selectedStepId: string | null;
  onSelectStep: (stepId: string) => void;
  /** Saves the run shown as a report. */
  onExport: (format: 'junit' | 'html') => void;
}

/** Pretty-printed JSON, or the text as it is. */
function readable(body: string, contentType: string | null): string {
  if (!contentType?.includes('json') && !/^\s*[[{]/.test(body)) return body;
  try {
    return JSON.stringify(JSON.parse(body), null, 2);
  } catch {
    return body;
  }
}

const sectionTitle = 'mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-737d8d)';

function ResultDetails({ result }: { result: ScenarioStepResult }) {
  const [headersOpen, setHeadersOpen] = useState(false);
  const response = result.response;
  return (
    <div className="space-y-3 border-t border-(--c-1c2029) bg-(--c-14171d) px-4 py-3 pl-11 text-[11.5px]">
      {result.url && (
        <p className="break-all font-mono text-(--c-aab1bd)">
          <span className={`mr-2 font-semibold ${result.method ? METHOD_COLORS[result.method] : ''}`}>{result.method}</span>
          {result.url}
        </p>
      )}
      {result.error && (
        <p className="flex items-start gap-1.5 break-words rounded border border-red-500/30 bg-red-500/10 px-2 py-1.5 font-mono text-red-300">
          <CircleX size={13} className="mt-px shrink-0" />
          {result.error}
        </p>
      )}
      {result.tests.length > 0 && (
        <div>
          <h4 className={sectionTitle}>Checks</h4>
          <ul className="space-y-0.5">
            {result.tests.map((test) => (
              <li key={test.id} className="flex items-start gap-1.5 font-mono">
                {test.passed ? <Check size={12} className="mt-0.5 shrink-0 text-emerald-400" /> : <X size={12} className="mt-0.5 shrink-0 text-red-400" />}
                <span className={test.passed ? 'text-(--c-aab1bd)' : 'text-red-300'}>
                  {test.label}
                  {!test.passed && <span className="text-(--c-858d9b)"> — {test.message ?? `got ${test.actual ?? 'nothing'}`}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.extracts.length > 0 && (
        <div>
          <h4 className={sectionTitle}>Saved values</h4>
          <ul className="space-y-0.5 font-mono">
            {result.extracts.map((extract) => (
              <li key={extract.id} className="truncate">
                <span className="text-blue-300">{`{{${extract.variable}}}`}</span>
                {extract.value === null ? (
                  <span className="text-amber-300"> not found{extract.message ? `: ${extract.message}` : ''}</span>
                ) : (
                  <span className="text-(--c-aab1bd)"> = {extract.value.slice(0, 200)}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.logs.length > 0 && (
        <div>
          <h4 className={sectionTitle}>Console</h4>
          {result.logs.map((log, index) => (
            <p key={index} className={`whitespace-pre-wrap break-words font-mono ${LOG_COLORS[log.level]}`}>
              <span className="text-(--c-626b7a)">{log.source} › </span>
              {log.text}
            </p>
          ))}
        </div>
      )}
      {result.query && <QueryDetails query={result.query} totalMs={result.totalMs} />}
      {response && (
        <div>
          <h4 className={sectionTitle}>Response</h4>
          <p className="mb-1.5 flex flex-wrap items-center gap-x-3 font-mono text-(--c-858d9b)">
            <span className={`font-semibold ${statusColor(response.status)}`}>
              {response.status} {response.statusText}
            </span>
            <span>{formatBytes(response.size)}</span>
            {result.totalMs !== null && <span>{formatDuration(result.totalMs)}</span>}
            <button type="button" onClick={() => setHeadersOpen((open) => !open)} className="flex items-center gap-0.5 hover:text-(--c-d5d8df)">
              {headersOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {response.headers.length} headers
            </button>
          </p>
          {headersOpen && (
            <dl className="mb-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 font-mono">
              {response.headers.map((header, index) => (
                <div key={index} className="contents">
                  <dt className="text-(--c-858d9b)">{header.name}</dt>
                  <dd className="break-all text-(--c-aab1bd)">{header.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {response.binary ? (
            <p className="text-(--c-626b7a)">Binary content ({response.contentType ?? 'unknown type'}).</p>
          ) : response.body ? (
            <pre className="max-h-72 overflow-auto rounded border border-(--c-252a33) bg-(--c-111318) p-2 font-mono text-[11px] leading-relaxed text-(--c-d1d5db)">
              {readable(response.body, response.contentType)}
            </pre>
          ) : (
            <p className="text-(--c-626b7a)">Empty body.</p>
          )}
          {response.cut && <p className="mt-1 text-[10.5px] text-(--c-626b7a)">Only the start of the body is kept with the run.</p>}
        </div>
      )}
    </div>
  );
}

/** Cell text of a query result value. */
const cellText = (value: unknown) => (value === null || value === undefined ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value));

function QueryDetails({ query, totalMs }: { query: ResultQuery; totalMs: number | null }) {
  return (
    <div>
      <h4 className={sectionTitle}>Query · {query.connectionName}</h4>
      <pre className="mb-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded border border-(--c-252a33) bg-(--c-111318) p-2 font-mono text-[11px] leading-relaxed text-(--c-d1d5db)">
        {query.query}
      </pre>
      <p className="mb-1.5 flex flex-wrap items-center gap-x-3 font-mono text-(--c-858d9b)">
        <span className="font-semibold text-cyan-300">
          {query.rowCount} {query.rowCount === 1 ? 'row' : 'rows'}
        </span>
        {totalMs !== null && <span>{formatDuration(totalMs)}</span>}
      </p>
      {query.columns.length > 0 && (
        <div className="max-h-72 overflow-auto rounded border border-(--c-252a33)">
          <table className="w-max min-w-full border-collapse font-mono text-[11px]">
            <thead className="sticky top-0 bg-(--c-151820)">
              <tr>
                {query.columns.map((column) => (
                  <th key={column} className="border-b border-r border-(--c-252a33) px-2 py-1 text-left font-medium text-(--c-9ca3af) last:border-r-0">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {query.rows.map((row, index) => (
                <tr key={index}>
                  {query.columns.map((column) => {
                    const value = cellText(row[column]);
                    return (
                      <td
                        key={column}
                        title={value}
                        className={`max-w-[280px] truncate border-b border-r border-(--c-1c2029) px-2 py-0.5 last:border-r-0 ${
                          row[column] === null || row[column] === undefined ? 'text-(--c-4b5563)' : 'text-(--c-d1d5db)'
                        }`}
                      >
                        {value}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {query.cut && <p className="mt-1 text-[10.5px] text-(--c-626b7a)">Only the first {query.rows.length} rows are kept with the run.</p>}
    </div>
  );
}

/** The report of a scenario run: totals, then each step with its checks and response. */
export default function ScenarioResults({
  results,
  summary,
  running,
  planned,
  viewedRun,
  runError,
  selectedStepId,
  onSelectStep,
  onExport,
}: ScenarioResultsProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null);
  const listEnd = useRef<HTMLDivElement>(null);
  const sent = results.filter((result) => result.kind !== 'delay').length;
  const iterations = useMemo(() => new Set(results.map((result) => result.iteration)).size, [results]);

  // A new run (or a saved one shown) opens its first failed step.
  const [shownSummary, setShownSummary] = useState(summary);
  if (summary !== shownSummary) {
    setShownSummary(summary);
    const firstFailed = summary ? results.find(failedResult)?.key : undefined;
    setExpanded(firstFailed ? new Set([firstFailed]) : new Set());
  }

  useEffect(() => {
    if (running) listEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [results.length, running]);

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const passedSteps = summary ? summary.steps - summary.failedSteps : 0;
  const skippedSteps = results.filter((result) => typeof result.skipped === 'string').length;
  const outcome = !summary ? null : summary.failedSteps > 0 ? 'failed' : summary.stopped ? 'stopped' : 'passed';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-3 border-b border-(--c-252a33) px-3 text-xs">
        <span className="font-semibold text-(--c-aab1bd)">Results</span>
        {running && (
          <span className="flex items-center gap-2 text-(--c-858d9b)">
            <Loader2 size={13} className="animate-spin text-blue-400" />
            Step {Math.min(sent + 1, Math.max(planned, 1))} of {planned}
            <span className="h-1 w-28 overflow-hidden rounded-full bg-(--c-252a33)">
              <span className="block h-full rounded-full bg-blue-500 transition-all" style={{ width: `${planned ? (sent / planned) * 100 : 0}%` }} />
            </span>
          </span>
        )}
        {summary && outcome && (
          <>
            <span
              className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide ${
                outcome === 'passed' ? 'bg-emerald-500/15 text-emerald-300' : outcome === 'failed' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'
              }`}
            >
              {outcome}
            </span>
            <span className="text-(--c-aab1bd)">
              {passedSteps}/{summary.steps} steps
            </span>
            {skippedSteps > 0 && <span className="text-(--c-858d9b)">{skippedSteps} skipped</span>}
            {summary.checks > 0 && (
              <span className={summary.failedChecks ? 'text-red-300' : 'text-(--c-aab1bd)'}>
                {summary.checks - summary.failedChecks}/{summary.checks} checks
              </span>
            )}
            <span className="text-(--c-858d9b)">{formatDuration(summary.totalMs)}</span>
          </>
        )}
        <span className="flex-1" />
        {viewedRun && (
          <span className="flex items-center gap-2 text-[11px] text-(--c-858d9b)">
            Saved run of {new Date(viewedRun.startedAt).toLocaleString()}
            {viewedRun.environmentName && <span className="text-emerald-300/80">· {viewedRun.environmentName}</span>}
          </span>
        )}
        {summary && !running && (
          <button
            type="button"
            title="Save the run as a JUnit XML or HTML report"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setExportMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-(--c-e5e7eb)"
          >
            <Download size={12} />
            Export
          </button>
        )}
        {exportMenu && (
          <ContextMenu
            x={exportMenu.x}
            y={exportMenu.y}
            onClose={() => setExportMenu(null)}
            items={[
              { label: 'JUnit XML (for CI)', onSelect: () => onExport('junit') },
              { label: 'HTML report', onSelect: () => onExport('html') },
            ]}
          />
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-auto" aria-label="Step results">
        {runError && (
          <p className="m-3 flex items-start gap-1.5 rounded border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-xs text-red-300">
            <CircleX size={13} className="mt-px shrink-0" />
            {runError}
          </p>
        )}
        {results.length === 0 && !running && !runError && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-(--c-626b7a)">
            <Play size={18} className="text-(--c-4b5563)" />
            <p>Run the scenario to see the result of each step here.</p>
          </div>
        )}
        <ol>
          {results.map((result, index) => {
            const skipped = typeof result.skipped === 'string';
            const failed = failedResult(result);
            const expandable = result.kind !== 'delay' && !skipped;
            const open = expanded.has(result.key);
            const passedChecks = result.tests.filter((test) => test.passed).length;
            const newIteration = (iterations > 1 || Boolean(result.data)) && (index === 0 || results[index - 1].iteration !== result.iteration);
            return (
              <li key={result.key}>
                {newIteration && (
                  <div className="sticky top-0 z-10 flex items-baseline gap-3 border-b border-(--c-1c2029) bg-(--c-171a21) px-3 py-1">
                    <span className="shrink-0 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-737d8d)">Iteration {result.iteration}</span>
                    {result.data && <RowValues row={result.data} />}
                  </div>
                )}
                <button
                  type="button"
                  aria-expanded={expandable ? open : undefined}
                  onClick={() => {
                    onSelectStep(result.stepId);
                    if (expandable) toggle(result.key);
                  }}
                  className={`flex w-full items-center gap-2.5 border-b border-(--c-1c2029) px-3 py-1.5 text-left text-xs hover:bg-(--c-171b24) ${
                    selectedStepId === result.stepId ? 'bg-(--c-171b24)' : ''
                  }`}
                >
                  {result.kind === 'delay' ? (
                    <Timer size={13} className="shrink-0 text-(--c-626b7a)" />
                  ) : skipped ? (
                    <span className="w-[13px] shrink-0 text-center font-mono text-xs text-(--c-626b7a)" aria-label="Skipped">
                      –
                    </span>
                  ) : failed ? (
                    <X size={13} className="shrink-0 text-red-400" aria-label="Failed" />
                  ) : (
                    <Check size={13} className="shrink-0 text-emerald-400" aria-label="Passed" />
                  )}
                  <span className="w-5 shrink-0 text-right font-mono text-[10.5px] text-(--c-626b7a)">{result.position}</span>
                  {result.kind === 'query' ? (
                    <Database size={12} className="w-9 shrink-0 text-cyan-400" />
                  ) : (
                    <span className={`w-9 shrink-0 font-mono text-[10px] font-bold ${result.method ? METHOD_COLORS[result.method] : 'text-(--c-626b7a)'}`}>
                      {result.method ? methodShort(result.method) : ''}
                    </span>
                  )}
                  <span className={`min-w-0 flex-1 truncate ${result.kind === 'delay' || skipped ? 'text-(--c-737d8d)' : 'text-(--c-d5d8df)'}`}>
                    {result.name || '(deleted request)'}
                    {result.location && <span className="text-(--c-626b7a)"> · {result.location}</span>}
                    {skipped && <span className="text-(--c-626b7a)"> · skipped{result.skipped ? ` (runs when ${result.skipped})` : ''}</span>}
                  </span>
                  {(result.attempts ?? 1) > 1 && (
                    <span className="shrink-0 rounded bg-amber-500/15 px-1 font-mono text-[10px] text-amber-300" title={`Passed or gave up on try ${result.attempts}`}>
                      try {result.attempts}
                    </span>
                  )}
                  {result.tests.length > 0 && (
                    <span className={`shrink-0 font-mono text-[10.5px] ${passedChecks === result.tests.length ? 'text-emerald-400' : 'text-red-400'}`}>
                      {passedChecks}/{result.tests.length}
                    </span>
                  )}
                  {result.kind === 'request' && !skipped && (
                    <span className={`w-9 shrink-0 text-right font-mono text-[11px] font-semibold ${statusColor(result.status)}`}>{result.status ?? 'ERR'}</span>
                  )}
                  {result.kind === 'query' && !skipped && (
                    <span
                      title="Rows returned, or rows changed"
                      className={`w-9 shrink-0 text-right font-mono text-[11px] font-semibold ${result.status === null ? 'text-red-400' : 'text-cyan-300'}`}
                    >
                      {result.status ?? 'ERR'}
                    </span>
                  )}
                  <span className="w-14 shrink-0 text-right font-mono text-[11px] text-(--c-858d9b)">
                    {result.totalMs === null ? '' : formatDuration(result.totalMs)}
                  </span>
                  {expandable ? (
                    open ? <ChevronDown size={13} className="shrink-0 text-(--c-626b7a)" /> : <ChevronRight size={13} className="shrink-0 text-(--c-626b7a)" />
                  ) : (
                    <span className="w-[13px] shrink-0" />
                  )}
                </button>
                {open && expandable && <ResultDetails result={result} />}
              </li>
            );
          })}
        </ol>
        <div ref={listEnd} />
      </div>
    </div>
  );
}

/** The data row of an iteration, as "name = value" pairs. */
function RowValues({ row }: { row: Record<string, string> }) {
  const entries = Object.entries(row);
  return (
    <span className="min-w-0 truncate font-mono text-[11px] text-(--c-858d9b)" title={entries.map(([name, value]) => `${name} = ${value}`).join('\n')}>
      {entries.map(([name, value], index) => (
        <span key={name}>
          {index > 0 && <span className="text-(--c-4b5563)"> · </span>}
          <span className="text-(--c-626b7a)">{name}</span> {value === '' ? <span className="text-(--c-4b5563)">(empty)</span> : value}
        </span>
      ))}
    </span>
  );
}
