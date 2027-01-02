import type { ReactNode } from 'react';

import { Loader2 } from '../../../core/icons';

export const controlClass = 'h-7 rounded border border-(--c-2b303b) bg-(--c-171b24) px-2 text-xs text-(--c-d5d8df) outline-none focus:border-blue-500 disabled:opacity-50';
export const iconButtonClass = 'shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white disabled:opacity-40';
const buttonClass = 'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-3 text-xs font-medium disabled:opacity-40';
export const mainButtonClass = `${buttonClass} bg-blue-600 text-[white] hover:bg-blue-500`;
export const plainButtonClass = `${buttonClass} border border-(--c-303541) text-(--c-aab1bd) hover:bg-(--c-252a34) hover:text-white`;
export const headCellClass = 'sticky top-0 z-[1] whitespace-nowrap border-b border-(--c-252a33) bg-(--c-14171d) px-3 py-1.5 text-left text-[11px] font-medium text-(--c-858d9b)';
export const cellClass = 'whitespace-nowrap px-3 py-1.5';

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
