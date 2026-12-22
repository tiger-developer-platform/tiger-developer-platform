import { useState } from 'react';
import type { AiFaultLocation } from '@tiger-developer-platform/contracts';

import { AlertTriangle, Loader2, Sparkles, X } from '../../../core/icons';
import type { HttpRequestDraft, RequestAuth, Variables } from '@tiger-developer-platform/http-engine/request';
import { applyChanges, defaultSelection, describeChanges, type ProposedChange } from '../lib/ai-changes';
import { requestSnapshot, type AiFixState } from '../tabs';

interface AiFixPanelProps {
  state: AiFixState;
  request: HttpRequestDraft;
  inheritedAuth: RequestAuth | null;
  variables: Variables;
  /** Sends the prepared report. */
  onAnalyze: () => void;
  /** Starts over with the request and response as they are now. */
  onRestart: () => void;
  onCancel: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onApply: (request: HttpRequestDraft, send: boolean) => void;
}

const FAULTS: Record<AiFaultLocation, string> = {
  request: 'Problem in the request',
  checks: 'Problem in the checks',
  variables: 'Problem in the variables',
  server: 'Problem on the server',
  unknown: 'Cause not certain',
};

const primary = 'rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50';
const secondary = 'rounded border border-(--c-343a46) px-3 py-1.5 text-xs text-(--c-aab1bd) hover:bg-(--c-252b36) disabled:opacity-50';

/** AI analysis of a failed request: what is sent, the cause, and the changes to choose from. */
export default function AiFixPanel(props: AiFixPanelProps) {
  const { state, onClose } = props;
  return (
    <section aria-label="Fix with AI" className="flex h-full min-h-0 flex-col bg-(--c-14171d)">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 text-xs">
        <Sparkles size={13} className="text-violet-400" />
        <span className="flex-1 font-medium text-(--c-e5e7eb)">Fix with AI</span>
        <button type="button" aria-label="Close" title="Close" onClick={onClose} className="rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white">
          <X size={13} />
        </button>
      </div>
      {state.status === 'setup' ? (
        <Setup {...props} />
      ) : state.status === 'preview' ? (
        <Preview {...props} />
      ) : state.status === 'running' ? (
        <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-xs text-(--c-858d9b)">
          <Loader2 size={18} className="animate-spin text-violet-400" />
          Looking for the cause…
          <button type="button" onClick={props.onCancel} className={secondary}>
            Cancel
          </button>
        </div>
      ) : state.status === 'failed' ? (
        <div className="space-y-3 overflow-auto p-4 text-xs">
          <p role="alert" className="break-words text-red-300">
            {state.error}
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={props.onRestart} className={primary}>
              Try again
            </button>
            <button type="button" onClick={props.onOpenSettings} className={secondary}>
              AI settings
            </button>
          </div>
        </div>
      ) : (
        <Result key={state.id} {...props} />
      )}
    </section>
  );
}

function Setup({ onOpenSettings, onRestart }: AiFixPanelProps) {
  return (
    <div className="space-y-3 overflow-auto p-4 text-xs leading-relaxed text-(--c-aab1bd)">
      <p>An AI model can look at the failed request, explain the cause and propose changes, which you review before they are applied.</p>
      <p>It is not set up yet. Choose a provider in the settings (OpenAI, Gemini, Claude and others with your own API key, GitHub Copilot with your account, or a model on your computer) and turn it on.</p>
      <div className="flex gap-2">
        <button type="button" onClick={onOpenSettings} className={primary}>
          Open AI settings
        </button>
        <button type="button" onClick={onRestart} className={secondary}>
          I have set it up
        </button>
      </div>
    </div>
  );
}

function Preview({ state, onAnalyze, onClose }: AiFixPanelProps) {
  const { target } = state;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <p className="shrink-0 px-3 py-2 text-[11px] leading-relaxed text-(--c-858d9b)">
        This text will be sent to {target?.label}
        {target?.editableUrl && ` at ${target.baseUrl}`}, model {target?.model}. Known secrets are replaced with placeholders; check that nothing else is private.
      </p>
      <pre
        tabIndex={0}
        aria-label="Text that will be sent"
        className="min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-words border-y border-(--c-252a33) bg-(--c-111318) p-3 font-mono text-[11px] text-(--c-c4c9d2)"
      >
        {state.report?.text}
      </pre>
      <div className="flex shrink-0 gap-2 p-3">
        <button type="button" onClick={onAnalyze} className={primary}>
          Send
        </button>
        <button type="button" onClick={onClose} className={secondary}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function Result({ state, request, inheritedAuth, variables, onRestart, onApply }: AiFixPanelProps) {
  const { result, report } = state;
  const [context] = useState(() => ({ report: report!, inheritedAuth, variables }));
  // Shown for the request that was analyzed, also when it is edited meanwhile.
  const [proposed] = useState(() => describeChanges(request, result!.changes, context));
  const [selected, setSelected] = useState(() => defaultSelection(proposed));
  const [applyError, setApplyError] = useState<string | null>(null);
  if (!result) return null;
  const changed = requestSnapshot(request) !== state.snapshot;
  const groups = (['request', 'checks'] as const).map((group) => ({
    group,
    items: proposed.map((item, index) => ({ item, index })).filter(({ item }) => item.group === group),
  }));

  const apply = (send: boolean) => {
    try {
      onApply(applyChanges(request, result.changes.filter((_change, index) => selected.has(index)), context), send);
    } catch (error) {
      setApplyError(`The changes could not be applied together: ${(error as Error).message}`);
    }
  };
  const toggle = (index: number) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(index)) next.add(index);
      return next;
    });

  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs">
      <div className="min-h-0 flex-1 select-text space-y-3 overflow-auto p-3">
        <div>
          <p className={`text-[10.5px] font-semibold uppercase tracking-wide ${result.fault === 'server' ? 'text-amber-300' : 'text-violet-400'}`}>{FAULTS[result.fault]}</p>
          <p className="mt-1 break-words text-sm font-medium text-(--c-e5e7eb)">{result.summary}</p>
          <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-(--c-aab1bd)">{result.explanation}</p>
        </div>
        {result.nextSteps && (
          <div className="rounded border border-(--c-2b303b) bg-(--c-171b24) p-2.5">
            <p className="font-medium text-(--c-d5d8df)">What you need to do</p>
            <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed text-(--c-aab1bd)">{result.nextSteps}</p>
          </div>
        )}
        {groups.map(({ group, items }) =>
          items.length ? (
            <div key={group}>
              <p className="mb-1.5 font-medium text-(--c-d5d8df)">{group === 'request' ? 'Changes to the request' : 'Changes to the checks'}</p>
              {group === 'checks' && (
                <p className="mb-1.5 flex gap-1.5 text-[11px] text-amber-300">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                  These change what counts as a success, not the request. Choose them only if the check is wrong, not the API.
                </p>
              )}
              <ul className="space-y-2">
                {items.map(({ item, index }) => (
                  <Change key={index} item={item} checked={selected.has(index)} onToggle={() => toggle(index)} />
                ))}
              </ul>
            </div>
          ) : null,
        )}
        {!proposed.length && <p className="text-(--c-858d9b)">No change to the request is proposed.</p>}
        <p className="text-[11px] text-(--c-626b7a)">
          {state.target && `${state.target.label}${state.target.editableUrl ? ` at ${state.target.baseUrl}` : ''} · `}
          {result.model} · {(result.inputTokens + result.outputTokens).toLocaleString('en-US')} tokens. AI answers can be wrong; check them.
        </p>
      </div>
      {(changed || applyError) && (
        <p role="alert" className="shrink-0 border-t border-(--c-252a33) px-3 py-2 text-[11px] text-amber-300">
          {changed ? 'The request was edited after this analysis. Analyze it again to apply changes.' : applyError}
        </p>
      )}
      <div className="flex shrink-0 flex-wrap gap-2 border-t border-(--c-252a33) p-3">
        {proposed.length > 0 && !changed && (
          <>
            <button type="button" disabled={!selected.size} onClick={() => apply(true)} className={primary}>
              Apply & Resend
            </button>
            <button type="button" disabled={!selected.size} onClick={() => apply(false)} className={secondary}>
              Apply
            </button>
          </>
        )}
        <button type="button" onClick={onRestart} className={secondary}>
          Analyze again
        </button>
      </div>
    </div>
  );
}

function Change({ item, checked, onToggle }: { item: ProposedChange; checked: boolean; onToggle: () => void }) {
  const value = 'max-h-40 overflow-auto whitespace-pre-wrap break-all rounded px-2 py-1 font-mono text-[11px]';
  return (
    <li className="rounded border border-(--c-2b303b) bg-(--c-171b24) p-2.5">
      <label className="flex items-start gap-2">
        <input type="checkbox" checked={checked} disabled={item.problem !== null} onChange={onToggle} className="mt-0.5 accent-blue-600" />
        <span className="min-w-0 flex-1">
          <span className="break-words font-medium text-(--c-d5d8df)">{item.label}</span>
          {item.change.reason && <span className="mt-0.5 block break-words text-[11px] text-(--c-858d9b)">{item.change.reason}</span>}
        </span>
      </label>
      <div className="mt-2 space-y-1">
        {item.before !== null && (
          <div className={`${value} bg-red-500/10 text-red-300`} aria-label="Before">
            − {item.before || '(empty)'}
          </div>
        )}
        <div className={`${value} ${item.after === null ? 'text-(--c-858d9b)' : 'bg-emerald-500/10 text-emerald-300'}`} aria-label="After">
          {item.after === null ? 'Turned off' : `+ ${item.after || '(empty)'}`}
        </div>
      </div>
      {item.warning && (
        <p className="mt-2 flex gap-1.5 text-[11px] text-amber-300">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          {item.warning}
        </p>
      )}
      {item.problem && <p className="mt-2 text-[11px] text-(--c-858d9b)">Cannot be applied: {item.problem}</p>}
    </li>
  );
}
