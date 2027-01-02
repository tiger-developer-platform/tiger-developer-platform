import type { ManagedServer, ServerState } from '@tiger-developer-platform/contracts';
import { useState, type ReactNode } from 'react';

import { Check, Copy, Database, Loader2, MessageSquareText, Play, RefreshCw, Server, Square } from '../../../core/icons';
import { canStart, canStop, progressOf, STATES } from '../lib/servers';

export const controlClass = 'h-7 rounded border border-(--c-2b303b) bg-(--c-171b24) px-2 text-xs text-(--c-d5d8df) outline-none focus:border-blue-500 disabled:opacity-50';
export const iconButtonClass = 'shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white disabled:opacity-40';
const buttonClass = 'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-40';
export const mainButtonClass = `${buttonClass} bg-blue-600 text-[white] hover:bg-blue-500`;
export const plainButtonClass = `${buttonClass} border border-(--c-303541) text-(--c-aab1bd) hover:bg-(--c-252a34) hover:text-white`;

/** Actions on a server, the same in the panel, the overview and its tab. */
export interface ServerActions {
  onStart: (server: ManagedServer) => void;
  onStop: (server: ManagedServer) => void;
  onRestart: (server: ManagedServer) => void;
}

/** Servers without a picture of their own get the general one. */
const PICTURES: Record<string, { Icon: typeof Server; color: string }> = {
  kafka: { Icon: MessageSquareText, color: 'text-violet-400' },
  postgresql: { Icon: Database, color: 'text-sky-400' },
};

export function ProductIcon({ product, size = 15 }: { product: string; size?: number }) {
  const { Icon, color } = PICTURES[product] ?? { Icon: Server, color: 'text-(--c-858d9b)' };
  return <Icon size={size} className={`shrink-0 ${color}`} />;
}

export const StateDot = ({ state }: { state: ServerState }) => <span aria-label={STATES[state].label} title={STATES[state].label} role="img" className={`h-2 w-2 shrink-0 rounded-full ${STATES[state].dot}`} />;

export function StateText({ state }: { state: ServerState }) {
  return (
    <span className={`flex items-center gap-1.5 text-xs font-medium ${STATES[state].text}`}>
      <span aria-hidden className={`h-2 w-2 rounded-full ${STATES[state].dot}`} />
      {STATES[state].label}
    </span>
  );
}

export function ProgressBar({ server, thin = false }: { server: ManagedServer; thin?: boolean }) {
  if (!server.progress) return null;
  const { text, part } = progressOf(server.progress);
  const percent = part === null ? null : Math.round(part * 100);
  return (
    <div className="min-w-0 flex-1">
      {!thin && (
        <div className="mb-1.5 flex justify-between text-xs text-(--c-aab1bd)">
          <span>{text}</span>
          {percent !== null && <span className="tabular-nums">{percent}%</span>}
        </div>
      )}
      <div role="progressbar" aria-label={text} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} className={`overflow-hidden rounded-full bg-(--c-252a34) ${thin ? 'h-0.5' : 'h-1.5'}`}>
        <div className={`h-full rounded-full bg-blue-500 transition-[width] ${percent === null ? 'w-1/3 animate-pulse' : ''}`} style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** Start or Stop, whichever can be done now. */
export function RunButton({ server, onStart, onStop }: { server: ManagedServer } & Pick<ServerActions, 'onStart' | 'onStop'>) {
  if (canStart(server)) {
    return (
      <button type="button" aria-label={`Start ${server.name}`} title="Start" onClick={() => onStart(server)} className="shrink-0 rounded p-1 text-emerald-400 hover:bg-(--c-2b303b)">
        <Play size={13} />
      </button>
    );
  }
  return (
    <button type="button" aria-label={`Stop ${server.name}`} title={server.state === 'installing' ? 'Cancel' : 'Stop'} disabled={!canStop(server)} onClick={() => onStop(server)} className="shrink-0 rounded p-1 text-red-400 hover:bg-(--c-2b303b) disabled:opacity-40">
      <Square size={12} />
    </button>
  );
}

/** The same with words, and Restart. */
export function RunButtons({ server, onStart, onStop, onRestart }: { server: ManagedServer } & ServerActions) {
  return (
    <>
      {canStart(server) && (
        <button type="button" onClick={() => onStart(server)} className={mainButtonClass}>
          <Play size={12} />
          Start
        </button>
      )}
      {!canStart(server) && (
        <button type="button" disabled={!canStop(server)} onClick={() => onStop(server)} className={plainButtonClass}>
          <Square size={11} />
          {server.state === 'installing' ? 'Cancel' : 'Stop'}
        </button>
      )}
      {server.state === 'running' && (
        <button type="button" onClick={() => onRestart(server)} className={plainButtonClass}>
          <RefreshCw size={12} />
          Restart
        </button>
      )}
    </>
  );
}

export function CopyButton({ label, text }: { label: string; text: () => string | Promise<string> }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(await text());
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <button type="button" aria-label={label} title={label} onClick={() => void copy().catch(() => undefined)} className={iconButtonClass}>
      {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
    </button>
  );
}

/** Takes the place of something that is loading, empty or failed. */
export function Notice({ loading = false, error = false, children, action }: { loading?: boolean; error?: boolean; children: ReactNode; action?: ReactNode }) {
  return (
    <div role={error ? 'alert' : undefined} className={`flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs leading-5 ${error ? 'text-red-300' : 'text-(--c-737d8d)'}`}>
      <span className="flex max-w-[520px] items-center gap-2 break-words">
        {loading && <Loader2 size={13} className="shrink-0 animate-spin" />}
        <span>{children}</span>
      </span>
      {action}
    </div>
  );
}
