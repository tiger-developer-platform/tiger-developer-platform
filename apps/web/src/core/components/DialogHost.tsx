import { useEffect, useRef, useState } from 'react';

import { AlertTriangle, Info } from '../icons';
import { settleDialog, subscribeDialogs, type DialogAnswer, type DialogRequest } from '../lib/dialogs';
import { primaryButtonClass, secondaryButtonClass } from './Modal';

const APP_NAME = 'Tiger Developer Platform';
const dangerButtonClass =
  'rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-[white] transition hover:bg-red-500';

/** Shows the confirm and alert dialogs of `lib/dialogs`, one at a time, above every other window. */
export default function DialogHost() {
  const [queue, setQueue] = useState<DialogRequest[]>([]);
  useEffect(() => subscribeDialogs(setQueue), []);
  const request = queue[0];
  return request ? <ConfirmWindow key={request.id} request={request} /> : null;
}

function ConfirmWindow({ request }: { request: DialogRequest }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const otherRef = useRef<HTMLButtonElement>(null);
  const answer = (value: DialogAnswer) => settleDialog(request.id, value);
  const alert = request.kind === 'alert';
  // A blank line separates the question from its details.
  const [message, ...rest] = request.message.split(/\n\s*\n/);
  const detail = rest.join('\n\n');

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    // A risky action starts on Cancel, so Enter does not confirm it by accident.
    (request.danger ? cancelRef.current : confirmRef.current)?.focus();

    // Captured before the windows below, whose own Escape would close them.
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        settleDialog(request.id, alert);
      } else if (event.key === 'Tab') {
        // Focus stays on the buttons.
        const buttons = [otherRef.current, cancelRef.current, confirmRef.current].filter(Boolean) as HTMLElement[];
        const index = buttons.indexOf(document.activeElement as HTMLElement);
        event.preventDefault();
        buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
      } else {
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      previous?.focus?.();
    };
  }, [request, alert]);

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[1px]">
      <div
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={`dialog-${request.id}-message`}
        aria-describedby={detail ? `dialog-${request.id}-detail` : undefined}
        className="dialog-pop w-full max-w-[420px] overflow-hidden rounded-xl border border-(--c-343a46) bg-(--c-1a1e27) shadow-2xl"
      >
        <div className="flex gap-3.5 px-5 pt-5 pb-4">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
              request.danger ? 'bg-red-500/10 text-red-400' : alert ? 'bg-blue-500/10 text-blue-400' : 'bg-amber-500/10 text-amber-400'
            }`}
          >
            {alert ? <Info size={18} /> : <AlertTriangle size={18} />}
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <h2 className="text-[11px] font-semibold uppercase tracking-widest text-(--c-737d8d)">{request.title ?? APP_NAME}</h2>
            <p id={`dialog-${request.id}-message`} className="mt-1.5 text-sm leading-relaxed break-words whitespace-pre-line text-(--c-e5e7eb)">
              {message}
            </p>
            {detail && (
              <p
                id={`dialog-${request.id}-detail`}
                className="mt-2 max-h-48 overflow-auto rounded-md border border-(--c-2b303b) bg-(--c-111318) px-3 py-2 text-xs leading-relaxed break-words whitespace-pre-line text-(--c-9ca3af)"
              >
                {detail}
              </p>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-(--c-2b303b) bg-(--c-171b24) px-5 py-3">
          {request.otherLabel && (
            <button ref={otherRef} type="button" onClick={() => answer('other')} className={`mr-auto ${secondaryButtonClass}`}>
              {request.otherLabel}
            </button>
          )}
          {!alert && (
            <button ref={cancelRef} type="button" onClick={() => answer(false)} className={secondaryButtonClass}>
              {request.cancelLabel ?? 'Cancel'}
            </button>
          )}
          <button
            ref={confirmRef}
            type="button"
            onClick={() => answer(true)}
            className={request.danger ? dangerButtonClass : primaryButtonClass}
          >
            {request.confirmLabel ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  );
}
