import type { AiChatToolCall, AiToolDecision } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Check, ChevronRight, CircleX, Loader2, Network, Square, X } from '../../../core/icons';
import { alertDialog } from '../../../core/lib/dialogs';

type Decide = (callId: string, decision: AiToolDecision) => Promise<void>;

const LABELS: Record<AiChatToolCall['status'], string> = { asking: 'Waits for you', running: 'Running…', done: 'Done', failed: 'Failed', declined: 'Declined', stopped: 'Stopped' };

/** Tools the model called. `onDecide`: the answer is being written, so a call can wait for the user. */
export default function ToolCalls({ calls, onDecide }: { calls: AiChatToolCall[]; onDecide?: Decide }) {
  return (
    <ul aria-label="Tool calls" className="my-3 space-y-1.5">
      {calls.map((call) => (
        <ToolCall key={call.id} call={call} onDecide={onDecide} />
      ))}
    </ul>
  );
}

function StatusIcon({ status }: { status: AiChatToolCall['status'] }) {
  if (status === 'running') return <Loader2 size={12} className="animate-spin text-blue-400" />;
  if (status === 'done') return <Check size={12} className="text-emerald-500" />;
  if (status === 'failed') return <CircleX size={12} className="text-red-400" />;
  if (status === 'declined') return <X size={12} className="text-(--c-737d8d)" />;
  if (status === 'stopped') return <Square size={10} className="text-(--c-737d8d)" />;
  return null;
}

const buttonClass = 'rounded-md border border-(--c-343a46) px-2.5 py-1 text-xs text-(--c-d1d5db) hover:bg-(--c-292e39) hover:text-white disabled:opacity-50';
const textClass = 'max-h-64 select-text overflow-auto whitespace-pre-wrap rounded-md bg-(--c-14171d) px-2.5 py-2 font-mono text-[11.5px] leading-relaxed text-(--c-c4c9d2) [overflow-wrap:anywhere]';

function ToolCall({ call, onDecide }: { call: AiChatToolCall; onDecide?: Decide }) {
  const asking = call.status === 'asking' && onDecide !== undefined;
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const shown = open || asking;
  const decide = (decision: AiToolDecision) => {
    setSent(true);
    onDecide?.(call.id, decision).catch((failure: unknown) => {
      setSent(false);
      void alertDialog(errorMessage(failure, 'The choice could not be sent.'));
    });
  };
  return (
    <li className={`rounded-lg border bg-(--c-171b24) ${asking ? 'border-amber-500/50' : 'border-(--c-2b303b)'}`}>
      <button type="button" aria-expanded={shown} disabled={asking} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-(--c-c4c9d2) enabled:hover:text-white">
        <ChevronRight size={12} className={`shrink-0 text-(--c-737d8d) ${shown ? 'rotate-90' : ''}`} />
        <Network size={12} className="shrink-0 text-(--c-737d8d)" />
        <span className="min-w-0 flex-1 truncate">
          {call.server} · <span className="font-mono">{call.tool}</span>
        </span>
        <span className={`flex shrink-0 items-center gap-1.5 text-[11px] ${asking ? 'text-amber-300' : 'text-(--c-737d8d)'}`}>
          <StatusIcon status={call.status} />
          {LABELS[call.status]}
        </span>
      </button>
      {shown && (
        <div className="space-y-2 px-3 pb-3">
          {asking && (
            <p className="text-xs text-(--c-9ca3af)">
              The model wants to run <span className="font-mono text-(--c-e5e7eb)">{call.tool}</span> on {call.server} with this input. The result is sent to the provider of this chat.
            </p>
          )}
          <pre aria-label="Input" className={textClass}>{call.input}</pre>
          {call.result && (
            <>
              <p className="text-[11px] text-(--c-737d8d)">Result</p>
              <pre aria-label="Result" className={textClass}>{call.result}</pre>
            </>
          )}
          {asking && (
            <div className="flex flex-wrap gap-1.5">
              <button type="button" disabled={sent} onClick={() => decide('allow')} className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">
                Allow Once
              </button>
              <button type="button" disabled={sent} onClick={() => decide('always')} title="Runs this tool without asking from now on, in all chats. Settings → MCP servers changes it back." className={buttonClass}>
                Always Allow This Tool
              </button>
              <button type="button" disabled={sent} onClick={() => decide('decline')} className={buttonClass}>
                Decline
              </button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
