import { useMemo, useState } from 'react';
import type { HttpSendResponse } from '@tiger-developer-platform/contracts';

import CodeEditor from '../../../core/components/CodeEditor';
import { AlertTriangle, Check, Copy, Download, Loader2, Send, Sparkles, X } from '../../../core/icons';
import { formatShortcut } from '../../../core/lib/menu';
import { formatBytes, formatDuration, prettyBody } from '@tiger-developer-platform/http-engine/request';
import type { ScriptLog } from '@tiger-developer-platform/http-engine/script';
import type { ExtractResult, TestResult } from '@tiger-developer-platform/http-engine/tests';
import { statusColor } from '../../../core/lib/methodStyle';
import ScriptConsole from './ScriptConsole';
import SubTabs from '../../../core/components/SubTabs';

interface ResponsePanelProps {
  response: HttpSendResponse | null;
  /** Results of the request's checks and variable saves (null: it has none). */
  testResults?: TestResult[] | null;
  extractResults?: ExtractResult[] | null;
  /** What the pre-request scripts logged (null: no scripts ran). */
  scriptLogs?: ScriptLog[] | null;
  error: string | null;
  sending: boolean;
  onCancel: () => void;
  /** Set when the last send failed: starts the AI analysis. */
  onFixWithAi?: () => void;
}

type View = 'body' | 'headers' | 'tests' | 'console';

const smallButtonClass =
  'flex items-center gap-1.5 rounded px-2 py-1 text-[11px] text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-white';

/** File name for saving a body, from the URL's last path part and the content type. */
function downloadName(response: HttpSendResponse): string {
  const last = new URL(response.url).pathname.split('/').filter(Boolean).pop();
  if (last && last.includes('.')) return last;
  const subtype = response.contentType?.split(';')[0].split('/')[1]?.split('+').pop();
  return `${last || 'response'}.${subtype || 'bin'}`;
}

function saveBody(response: HttpSendResponse) {
  const bytes =
    response.bodyEncoding === 'base64'
      ? Uint8Array.from(atob(response.body), (char) => char.charCodeAt(0))
      : new TextEncoder().encode(response.body);
  const url = URL.createObjectURL(new Blob([bytes], { type: response.contentType ?? 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = downloadName(response);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Response of the last send: status line, body (pretty or raw) and headers. */
export default function ResponsePanel({ response, testResults, extractResults, scriptLogs, error, sending, onCancel, onFixWithAi }: ResponsePanelProps) {
  const [view, setView] = useState<View>('body');
  const [raw, setRaw] = useState(false);
  const [copied, setCopied] = useState(false);
  const pretty = useMemo(() => (response ? prettyBody(response) : null), [response]);

  const fixButton = onFixWithAi && (
    <button type="button" onClick={onFixWithAi} className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-300 hover:bg-violet-500/20">
      <Sparkles size={12} />
      Fix with AI
    </button>
  );

  if (sending) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 text-xs text-(--c-858d9b)">
        <Loader2 size={20} className="animate-spin text-blue-400" />
        Sending request…
        <button type="button" onClick={onCancel} className={smallButtonClass}>
          Cancel
        </button>
      </div>
    );
  }

  if (error) {
    const logs = scriptLogs ?? [];
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className={`flex flex-col items-center justify-center gap-2 px-6 text-center ${logs.length ? 'shrink-0 py-6' : 'flex-1'}`}>
          <AlertTriangle size={20} className="text-red-400" />
          <p className="text-sm font-medium text-(--c-e5e7eb)">Could not send the request</p>
          <p className="max-w-[520px] whitespace-pre-wrap break-words font-mono text-xs text-red-300">{error}</p>
          {fixButton}
        </div>
        {logs.length > 0 && (
          <div className="min-h-0 flex-1 overflow-auto border-t border-(--c-252a33)">
            <p className="px-3 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-626b7a)">Console</p>
            <ScriptConsole logs={logs} />
          </div>
        )}
      </div>
    );
  }

  if (!response || !pretty) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-(--c-626b7a)">
        <Send size={22} className="text-(--c-4b5563)" />
        <span>
          Press <strong className="text-(--c-9ca3af)">Send</strong> ({formatShortcut('Ctrl+Enter')}) to see the response here
        </span>
      </div>
    );
  }

  const image = response.bodyEncoding === 'base64' && response.contentType?.startsWith('image/');
  const shownText = raw ? response.body : pretty.text;
  const tests = testResults ?? [];
  const extracts = extractResults ?? [];
  const hasTests = tests.length > 0 || extracts.length > 0;
  const passed = tests.filter((result) => result.passed).length;
  const logs = scriptLogs ?? [];
  const shownView = (view === 'tests' && !hasTests) || (view === 'console' && !logs.length) ? 'body' : view;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SubTabs<View>
        label="Response"
        value={shownView}
        onChange={setView}
        items={[
          { id: 'body', label: 'Body' },
          { id: 'headers', label: 'Headers', badge: response.headers.length },
          ...(hasTests ? [{ id: 'tests' as const, label: 'Tests', badge: tests.length ? `${passed}/${tests.length}` : null }] : []),
          ...(logs.length ? [{ id: 'console' as const, label: 'Console', badge: logs.length }] : []),
        ]}
        actions={
          <div className="flex items-center gap-3 text-[11px]">
            {fixButton}
            {tests.length > 0 && (
              <button
                type="button"
                onClick={() => setView('tests')}
                className={`font-semibold ${passed === tests.length ? 'text-emerald-400' : 'text-red-400'}`}
                title="Show the check results"
              >
                {passed === tests.length ? `${passed} passed` : `${tests.length - passed} failed`}
              </button>
            )}
            <span className={`font-semibold ${statusColor(response.status)}`} title="Status">
              {response.status} {response.statusText}
            </span>
            {response.redirects ? (
              <span className="text-(--c-858d9b)" title={`Final address: ${response.url}`}>
                {response.redirects} redirect{response.redirects === 1 ? '' : 's'}
              </span>
            ) : null}
            <span className="text-(--c-858d9b)" title={`Headers after ${formatDuration(response.headersMs)}`}>
              {formatDuration(response.totalMs)}
            </span>
            <span className="text-(--c-858d9b)" title="Body size">
              {formatBytes(response.size)}
            </span>
          </div>
        }
      />

      {response.truncated && (
        <p className="shrink-0 border-b border-(--c-252a33) bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300">
          The body is larger than 20 MB; only the first 20 MB are shown. Save it to keep the whole file.
        </p>
      )}

      {shownView === 'console' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <ScriptConsole logs={logs} />
        </div>
      ) : shownView === 'tests' ? (
        <div className="min-h-0 flex-1 overflow-auto p-2">
          {tests.length > 0 && (
            <ul aria-label="Check results" className="space-y-0.5">
              {tests.map((result) => (
                <li key={result.id} className="flex items-start gap-2 rounded px-2 py-1.5 text-xs hover:bg-(--c-171b24)">
                  {result.passed ? (
                    <Check size={13} className="mt-0.5 shrink-0 text-emerald-400" aria-label="Passed" />
                  ) : (
                    <X size={13} className="mt-0.5 shrink-0 text-red-400" aria-label="Failed" />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="font-mono text-(--c-d5d8df)">{result.label}</span>
                    {!result.passed && (
                      <p className="mt-0.5 break-words text-[11px] text-(--c-858d9b)">
                        {result.message ?? 'Got:'}{' '}
                        {result.actual !== null && <span className="font-mono text-red-300">{result.actual.slice(0, 300)}</span>}
                      </p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {extracts.length > 0 && (
            <div className="mt-2 border-t border-(--c-252a33) pt-2">
              <p className="px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-626b7a)">Saved to variables</p>
              <ul aria-label="Saved variables" className="space-y-0.5">
                {extracts.map((result) => (
                  <li key={result.id} className="flex items-start gap-2 px-2 py-1 text-xs">
                    <span className="shrink-0 font-mono text-(--c-d5d8df)">{`{{${result.variable}}}`}</span>
                    {result.message === null ? (
                      <span className="min-w-0 truncate text-(--c-858d9b)" title={result.value ?? ''}>
                        = <span className="font-mono text-emerald-300">{(result.value ?? '').slice(0, 120)}</span> ({result.scope})
                      </span>
                    ) : (
                      <span className="text-amber-300">{result.message}</span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : shownView === 'body' ? (
        <>
          <div className="flex shrink-0 items-center gap-1 px-2 py-1">
            {response.bodyEncoding === 'text' && pretty.language === 'json' && (
              <div className="mr-1 flex rounded border border-(--c-303541) p-0.5" role="radiogroup" aria-label="Body view">
                {(['Pretty', 'Raw'] as const).map((label) => {
                  const checked = (label === 'Raw') === raw;
                  return (
                    <button
                      key={label}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      onClick={() => setRaw(label === 'Raw')}
                      className={`rounded px-2 py-0.5 text-[11px] ${checked ? 'bg-(--c-2b303b) text-white' : 'text-(--c-858d9b) hover:text-white'}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            )}
            <span className="truncate text-[11px] text-(--c-626b7a)">{response.contentType ?? 'No content type'}</span>
            <div className="ml-auto flex items-center gap-1">
              {response.bodyEncoding === 'text' && (
                <button
                  type="button"
                  className={smallButtonClass}
                  onClick={() => {
                    void navigator.clipboard.writeText(shownText);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1200);
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              )}
              <button type="button" className={smallButtonClass} onClick={() => saveBody(response)}>
                <Download size={12} />
                Save
              </button>
            </div>
          </div>
          <div className="min-h-0 flex-1 border-t border-(--c-252a33)">
            {response.bodyEncoding === 'text' ? (
              response.body ? (
                <CodeEditor value={shownText} language={raw ? 'text' : pretty.language} readOnly ariaLabel="Response body" />
              ) : (
                <p className="p-4 text-xs text-(--c-626b7a)">The response has no body.</p>
              )
            ) : image ? (
              <div className="flex h-full items-center justify-center overflow-auto p-4">
                <img
                  src={`data:${response.contentType};base64,${response.body}`}
                  alt="Response"
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            ) : (
              <p className="p-4 text-xs text-(--c-858d9b)">
                Binary content ({formatBytes(response.size)}). Use Save to keep it as a file.
              </p>
            )}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="w-full table-fixed border-collapse font-mono text-xs">
            <tbody>
              {response.headers.map((header, index) => (
                <tr key={`${header.name}-${index}`} className="border-b border-(--c-252a33) align-top">
                  <td className="w-1/3 break-words px-3 py-1.5 text-(--c-9ca3af)">{header.name}</td>
                  <td className="break-all px-3 py-1.5 text-(--c-d5d8df) select-text">{header.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
