import { useEffect, useId, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { Info } from '../icons';

const WIDTH = 270;
const MARGIN = 8;

interface InfoTipProps {
  /** The explained term, always visible. */
  children: ReactNode;
  title: string;
  text: string;
  /** A line under the text, such as the explanation with real numbers. */
  example?: string;
}

/** A label with an info icon; hovering or focusing it explains the term. */
export default function InfoTip({ children, title, text, example }: InfoTipProps) {
  const id = useId();
  // The panel is fixed and outside the parents, so scrolling tables do not cut it off.
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const open = place !== null;

  useEffect(() => {
    if (!open) return;
    const close = () => setPlace(null);
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close();
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const show = (element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    const left = Math.max(MARGIN, Math.min(rect.left + rect.width / 2 - WIDTH / 2, window.innerWidth - WIDTH - MARGIN));
    const below = rect.bottom < window.innerHeight * 0.65;
    setPlace(below ? { left, top: rect.bottom + 6 } : { left, bottom: window.innerHeight - rect.top + 6 });
  };

  return (
    <>
      <span
        tabIndex={0}
        aria-describedby={open ? id : undefined}
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={() => setPlace(null)}
        onFocus={(event) => show(event.currentTarget)}
        onBlur={() => setPlace(null)}
        className="inline-flex cursor-help items-center gap-1 whitespace-nowrap rounded-sm outline-none hover:text-(--c-d1d5db) focus-visible:ring-1 focus-visible:ring-blue-500"
      >
        {children}
        <Info size={11} className="shrink-0 opacity-60" />
      </span>
      {place &&
        createPortal(
          <div
            id={id}
            role="tooltip"
            style={{ ...place, width: WIDTH }}
            className="pointer-events-none fixed z-50 rounded-lg border border-(--c-343a46) bg-(--c-1a1e27) px-3 py-2.5 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-(--c-aab1bd) shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
          >
            <p className="mb-1 font-semibold text-(--c-e5e7eb)">{title}</p>
            <p>{text}</p>
            {example && <p className="mt-2 border-t border-(--c-2b303b) pt-2 text-(--c-d1d5db)">{example}</p>}
          </div>,
          document.body,
        )}
    </>
  );
}
