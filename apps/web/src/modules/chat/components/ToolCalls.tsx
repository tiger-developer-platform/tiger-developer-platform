import type { AiChatToolCall, AiToolDecision } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Check, ChevronRight, CircleX, Loader2, Network, Square, Terminal, X } from '../../../core/icons';
import { alertDialog } from '../../../core/lib/dialogs';
import { foldCalls, inputLine, inputParts } from '../lib/toolSteps';

type Decide = (callId: string, decision: AiToolDecision) => Promise<void>;

const LABELS: Record<AiChatToolCall['status'], string> = { asking: 'Waits for you', running: 'Running…', done: 'Done', failed: 'Failed', declined: 'Declined', stopped: 'Stopped' };

/** Tools the model called. `onDecide`: the answer is being written, so a call can wait for the user. */
export default function ToolCalls({ calls, onDecide }: { calls: AiChatToolCall[]; onDecide?: Decide }) {
  const { folded, shown } = foldCalls(calls);
  // One is asked for at a time; the answer to it can cover the others.
  const first = shown.find((call) => call.status === 'asking');
  return (
    <ul aria-label="Tool calls" className="my-3 space-y-1.5">
      {folded.length > 0 && <FoldedCalls calls={folded} onDecide={onDecide} />}
      {shown.map((call) => (
        <ToolCall key={call.id} call={call} queued={call.status === 'asking' && call !== first} onDecide={onDecide} />
      ))}
    </ul>
  );
}

function FoldedCalls({ calls, onDecide }: { calls: AiChatToolCall[]; onDecide?: Decide }) {
  const [open, setOpen] = useState(false);
  const count = (status: AiChatToolCall['status']) => calls.filter((call) => call.status === status).length;
  const running = count('running');
  const others = (['failed', 'declined', 'stopped'] as const).flatMap((status) => (count(status) ? [`${count(status)} ${status}`] : []));
  return (
    <li className="rounded-lg border border-(--c-2b303b) bg-(--c-171b24)">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-(--c-c4c9d2) hover:text-white">
        <ChevronRight size={12} className={`shrink-0 text-(--c-737d8d) ${open ? 'rotate-90' : ''}`} />
        <span className="min-w-0 flex-1 truncate">
          {[...new Set(calls.map((call) => call.server))].join(', ')} · {calls.length} calls
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-(--c-737d8d)">
          <StatusIcon status={running ? 'running' : 'done'} />
          {[running ? `${running} running` : 'Done', ...others].join(' · ')}
        </span>
      </button>
      {open && (
        <ul className="space-y-1.5 px-2 pb-2">
          {calls.map((call) => (
            <ToolCall key={call.id} call={call} onDecide={onDecide} />
          ))}
        </ul>
      )}
    </li>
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

/** `queued`: it waits for the user behind another call, and is folded until it is its turn. */
function ToolCall({ call, queued = false, onDecide }: { call: AiChatToolCall; queued?: boolean; onDecide?: Decide }) {
  const asking = call.status === 'asking' && onDecide !== undefined;
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const running = call.status === 'running' && onDecide !== undefined;
  // What a command prints is shown while it runs.
  const shown = open || (asking && !queued) || (running && Boolean(call.computer));
  const Icon = call.computer ? Terminal : Network;
  const inputs = inputParts(call);
  const decide = (decision: AiToolDecision) => {
    setSent(true);
    onDecide?.(call.id, decision).catch((failure: unknown) => {
      setSent(false);
      void alertDialog(errorMessage(failure, 'The choice could not be sent.'));
    });
  };
  return (
    <li className={`rounded-lg border bg-(--c-171b24) ${asking ? 'border-amber-500/50' : 'border-(--c-2b303b)'}`}>
      <button type="button" aria-expanded={shown} disabled={asking && !queued} onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-(--c-c4c9d2) enabled:hover:text-white">
        <ChevronRight size={12} className={`shrink-0 text-(--c-737d8d) ${shown ? 'rotate-90' : ''}`} />
        <Icon size={12} className="shrink-0 text-(--c-737d8d)" />
        <span className="min-w-0 flex-1 truncate">
          {call.server} · <span className="font-mono">{call.tool}</span>
          {!shown && <span className="ml-2 font-mono text-(--c-737d8d)">{inputLine(call)}</span>}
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
              {call.note ? (
                <span className="mb-1 block text-(--c-e5e7eb) [overflow-wrap:anywhere]">{call.note}</span>
              ) : (
                <>
                  The model wants to run <span className="font-mono text-(--c-e5e7eb)">{call.tool}</span> on {call.server} with this input.
                </>
              )}{' '}
              The result is sent to the provider of this chat.
            </p>
          )}
          {inputs.map(({ label, text }) => (
            <div key={label}>
              {inputs.length > 1 && <p className="mb-1 text-[11px] text-(--c-737d8d)">{label}</p>}
              <pre aria-label={label} className={textClass}>{text}</pre>
            </div>
          ))}
          {call.result && (
            <>
              <p className="text-[11px] text-(--c-737d8d)">{running ? 'Output' : 'Result'}</p>
              <pre
                aria-label={running ? 'Output' : 'Result'}
                className={textClass}
                ref={(element) => {
                  // Follows the output.
                  if (element && running) element.scrollTop = element.scrollHeight;
                }}
              >{call.result}</pre>
            </>
          )}
          {asking && (
            <div className="flex flex-wrap gap-1.5">
              <button type="button" disabled={sent} onClick={() => decide('allow')} className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">
                Allow Once
              </button>
              {!call.computer && (
                <button
                  type="button"
                  disabled={sent}
                  onClick={() => decide('chat')}
                  title={
                    call.reads
                      ? `Runs all tools of ${call.server} that only read, as the server says, without asking in this chat until the app closes. Others are still asked for.`
                      : 'Runs this tool without asking in this chat until the app closes, with any input.'
                  }
                  className={buttonClass}
                >
                  {call.reads ? `Allow Reading from ${call.server} in This Chat` : 'Allow This Tool in This Chat'}
                </button>
              )}
              {call.always !== 'never' && (
                <button
                  type="button"
                  disabled={sent}
                  onClick={() => decide('always')}
                  title={
                    call.always === 'chat'
                      ? 'Runs this tool in this folder without asking until the app closes. Hidden files are still asked for.'
                      : 'Runs this tool without asking from now on, in all chats. Settings → MCP servers changes it back.'
                  }
                  className={buttonClass}
                >
                  {call.always === 'chat' ? 'Allow in This Chat' : 'Always Allow This Tool'}
                </button>
              )}
              <button type="button" disabled={sent} onClick={() => decide('decline')} className={buttonClass}>
                Decline
              </button>
            </div>
          )}
          {running && (
            <button type="button" onClick={() => onDecide(call.id, 'stop').catch(() => undefined)} title="Ends this call; the answer goes on" className={buttonClass}>
              Stop
            </button>
          )}
        </div>
      )}
    </li>
  );
}
