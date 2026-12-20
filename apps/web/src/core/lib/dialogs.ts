/**
 * Themed replacements for window.confirm / window.alert. The requests are
 * queued here and shown one at a time by `DialogHost` (mounted by the shell).
 */

export interface ConfirmOptions {
  /** The question. A blank line splits it from details shown smaller below. */
  message: string;
  /** Window title; default: the app's name. */
  title?: string;
  /** Default: "OK". */
  confirmLabel?: string;
  /** Default: "Cancel". */
  cancelLabel?: string;
  /** For deleting or discarding: a red confirm button. */
  danger?: boolean;
}

export interface DialogRequest extends ConfirmOptions {
  id: number;
  /** An alert has only the confirm button. */
  kind: 'confirm' | 'alert';
  resolve(confirmed: boolean): void;
}

type Listener = (queue: DialogRequest[]) => void;

let queue: DialogRequest[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

const publish = () => {
  for (const listener of listeners) listener(queue);
};

/** Subscribes the host to the queue; returns the unsubscribe function. */
export function subscribeDialogs(listener: Listener): () => void {
  listeners.add(listener);
  listener(queue);
  return () => listeners.delete(listener);
}

/** Answers the dialog `id` and removes it from the queue. */
export function settleDialog(id: number, confirmed: boolean) {
  const request = queue.find((item) => item.id === id);
  if (!request) return;
  queue = queue.filter((item) => item.id !== id);
  publish();
  request.resolve(confirmed);
}

const open = (kind: DialogRequest['kind'], options: ConfirmOptions | string) =>
  new Promise<boolean>((resolve) => {
    const base = typeof options === 'string' ? { message: options } : options;
    // Without a host (tests, a page outside the shell) the browser's dialog is used.
    if (listeners.size === 0) {
      if (kind === 'alert') {
        window.alert(base.message);
        resolve(true);
      } else resolve(window.confirm(base.message));
      return;
    }
    queue = [...queue, { ...base, id: nextId++, kind, resolve }];
    publish();
  });

/** Asks a yes/no question; true when confirmed. */
export const confirmDialog = (options: ConfirmOptions | string) => open('confirm', options);

/** Shows a message with an OK button; resolves when it is closed. */
export const alertDialog = async (options: Omit<ConfirmOptions, 'cancelLabel' | 'danger'> | string) => {
  await open('alert', options);
};
