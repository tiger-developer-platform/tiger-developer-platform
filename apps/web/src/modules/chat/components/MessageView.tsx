import type { AiChatMessage, AiProvider } from '@tiger-developer-platform/contracts';
import { memo } from 'react';

import { AlertTriangle, NotebookText, Pencil, RefreshCw } from '../../../core/icons';
import { providerLabel } from '../lib/models';
import { answerParts } from '../lib/toolSteps';
import AttachmentChips from './AttachmentChips';
import CopyButton from './CopyButton';
import Markdown, { type CodeHandlers } from './Markdown';
import ToolCalls from './ToolCalls';

interface MessageViewProps {
  message: AiChatMessage;
  providers: AiProvider[];
  handlers: CodeHandlers;
  /** Asks this question again with changes; null while an answer is written. */
  onEdit: ((message: AiChatMessage) => Promise<void>) | null;
  /** Last answer only: asks its question again. */
  onRetry: (() => void) | null;
  onSaveNote: (message: AiChatMessage) => void;
}

const actionClass = 'rounded p-1 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white';
const number = new Intl.NumberFormat('en-US');

function MessageView({ message, providers, handlers, onEdit, onRetry, onSaveNote }: MessageViewProps) {
  if (message.role === 'user') {
    return (
      <div className="group flex flex-col items-end gap-1.5">
        <AttachmentChips attachments={message.attachments} />
        {message.text && (
          <div className="max-w-[85%] select-text whitespace-pre-wrap rounded-xl bg-(--c-252a34) px-3.5 py-2 text-[13.5px] leading-relaxed text-(--c-e5e7eb) [overflow-wrap:anywhere]">{message.text}</div>
        )}
        <div className="flex gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {message.text && <CopyButton text={message.text} label="Copy question" />}
          {onEdit && (
            <button type="button" onClick={() => void onEdit(message)} title="Edit and ask again" aria-label="Edit and ask again" className={actionClass}>
              <Pencil size={12} />
            </button>
          )}
        </div>
      </div>
    );
  }
  const tokens = message.inputTokens + message.outputTokens;
  return (
    <div>
      {answerParts(message.text, message.tools).map((part, index) =>
        part.kind === 'text' ? <Markdown key={index} text={part.text} handlers={handlers} /> : <ToolCalls key={index} calls={part.calls} />,
      )}
      {message.status === 'failed' && (
        <p role="alert" className="mt-2 flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-300">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" />
          <span className="min-w-0 select-text whitespace-pre-line [overflow-wrap:anywhere]">{message.error}</span>
        </p>
      )}
      {message.status === 'stopped' && <p className="mt-2 text-xs text-(--c-737d8d)">You stopped this answer.</p>}
      {message.status === 'cut' && <p className="mt-2 text-xs text-amber-300">The answer reached the length limit. Ask to continue for the rest.</p>}
      <div className="mt-1.5 flex items-center gap-0.5 text-[10.5px] text-(--c-737d8d)">
        {message.text && <CopyButton text={message.text} label="Copy answer" />}
        {message.text && (
          <button type="button" onClick={() => onSaveNote(message)} title="Save to Notes" aria-label="Save to Notes" className={actionClass}>
            <NotebookText size={12} />
          </button>
        )}
        {onRetry && (
          <button type="button" onClick={onRetry} title="Ask again" aria-label="Ask again" className={actionClass}>
            <RefreshCw size={12} />
          </button>
        )}
        <span className="ml-1 truncate" title={tokens ? `${number.format(message.inputTokens)} tokens read, ${number.format(message.outputTokens)} written` : undefined}>
          {providerLabel(providers, message.provider)} · {message.model}
          {tokens > 0 && ` · ${number.format(tokens)} tokens`}
        </span>
      </div>
    </div>
  );
}

export default memo(MessageView);
