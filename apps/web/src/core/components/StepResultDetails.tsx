import type { HttpHeader } from '@tiger-developer-platform/contracts';
import type { SampleRequest } from '@tiger-developer-platform/http-engine/load-samples';
import { formatBytes, formatDuration } from '@tiger-developer-platform/http-engine/request';
import type { ScenarioStepResult } from '@tiger-developer-platform/http-engine/scenario';
import type { ResultQuery } from '@tiger-developer-platform/http-engine/scenario-query';
import { useState } from 'react';

import { Check, ChevronDown, ChevronRight, CircleX, X } from '../icons';
import { LOG_COLORS, METHOD_COLORS, statusColor } from '../lib/methodStyle';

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

const bodyClass = 'max-h-72 overflow-auto rounded border border-(--c-252a33) bg-(--c-111318) p-2 font-mono text-[11px] leading-relaxed text-(--c-d1d5db)';

function HeadersToggle({ count, open, onToggle }: { count: number; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle} className="flex items-center gap-0.5 hover:text-(--c-d5d8df)">
      {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      {count} headers
    </button>
  );
}

function HeaderList({ headers }: { headers: HttpHeader[] }) {
  return (
    <dl className="mb-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 font-mono">
      {headers.map((header, index) => (
        <div key={index} className="contents">
          <dt className="text-(--c-858d9b)">{header.name}</dt>
          <dd className="break-all text-(--c-aab1bd)">{header.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function RequestDetails({ request }: { request: SampleRequest }) {
  const [headersOpen, setHeadersOpen] = useState(true);
  const contentType = request.headers.find((header) => header.name.toLowerCase() === 'content-type')?.value ?? null;
  return (
    <div>
      <h4 className={sectionTitle}>Request</h4>
      <p className="mb-1.5 flex flex-wrap items-center gap-x-3 font-mono text-(--c-858d9b)">
        <HeadersToggle count={request.headers.length} open={headersOpen} onToggle={() => setHeadersOpen((open) => !open)} />
      </p>
      {headersOpen && request.headers.length > 0 && <HeaderList headers={request.headers} />}
      {request.parts ? (
        <HeaderList headers={request.parts.map((part) => ({ name: part.name, value: part.file ? `File: ${part.value}` : part.value }))} />
      ) : request.body ? (
        <pre className={bodyClass}>{readable(request.body, contentType)}</pre>
      ) : (
        <p className="text-(--c-626b7a)">No body.</p>
      )}
      {request.cut && <p className="mt-1 text-[10.5px] text-(--c-626b7a)">Only the start of the body is kept with the run.</p>}
    </div>
  );
}

/** A step's result: its checks, saved values, the request (when kept) and the response or query result. */
export default function StepResultDetails({ result }: { result: ScenarioStepResult & { request?: SampleRequest | null } }) {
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
      {result.request && <RequestDetails request={result.request} />}
      {response && (
        <div>
          <h4 className={sectionTitle}>Response</h4>
          <p className="mb-1.5 flex flex-wrap items-center gap-x-3 font-mono text-(--c-858d9b)">
            <span className={`font-semibold ${statusColor(response.status)}`}>
              {response.status} {response.statusText}
            </span>
            <span>{formatBytes(response.size)}</span>
            {result.totalMs !== null && <span>{formatDuration(result.totalMs)}</span>}
            <HeadersToggle count={response.headers.length} open={headersOpen} onToggle={() => setHeadersOpen((open) => !open)} />
          </p>
          {headersOpen && <HeaderList headers={response.headers} />}
          {response.binary ? (
            <p className="text-(--c-626b7a)">Binary content ({response.contentType ?? 'unknown type'}).</p>
          ) : response.body ? (
            <pre className={bodyClass}>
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
