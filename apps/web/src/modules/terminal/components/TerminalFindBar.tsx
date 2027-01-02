import type { ISearchOptions } from '@xterm/addon-search';
import { useEffect, useRef, useState } from 'react';

import { ChevronDown, ChevronUp, X } from '../../../core/icons';
import { isDarkTheme, useTheme } from '../../../core/lib/theme';
import type { TerminalView } from '../lib/terminalStore';

const DARK: ISearchOptions = {
  decorations: { matchBackground: '#6b5320', matchOverviewRuler: '#d8a33c', activeMatchBackground: '#b45309', activeMatchColorOverviewRuler: '#f97316' },
};
const LIGHT: ISearchOptions = {
  decorations: { matchBackground: '#f6dc9a', matchOverviewRuler: '#d8a33c', activeMatchBackground: '#f2a75c', activeMatchColorOverviewRuler: '#ea580c' },
};

const buttonClass = 'rounded p-1 text-gray-400 hover:bg-(--c-292e39) hover:text-white disabled:opacity-40';

/** Searches what the terminal shows and has shown. */
export default function TerminalFindBar({ view, onClose }: { view: TerminalView; onClose: () => void }) {
  const { search } = view;
  const options = isDarkTheme(useTheme()) ? DARK : LIGHT;
  const [text, setText] = useState(() => view.term.getSelection().split('\n')[0]);
  const [result, setResult] = useState<{ index: number; count: number }>({ index: -1, count: 0 });
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.select();
    const results = search.onDidChangeResults(({ resultIndex, resultCount }) => setResult({ index: resultIndex, count: resultCount }));
    return () => {
      results.dispose();
      search.clearDecorations();
    };
  }, [search]);

  useEffect(() => {
    // The newest output is at the bottom, so the search goes up from there.
    if (text) search.findPrevious(text, { ...options, incremental: true });
    else search.clearDecorations();
  }, [search, text, options]);

  const step = (up: boolean) => {
    if (!text) return;
    if (up) search.findPrevious(text, options);
    else search.findNext(text, options);
  };
  const count = !text ? '' : result.count === 0 ? 'No results' : result.index < 0 ? `${result.count} found` : `${result.index + 1} of ${result.count}`;

  return (
    <div role="search" className="absolute right-4 top-1 z-10 flex items-center gap-1 rounded-md border border-(--c-343a46) bg-(--c-1a1e27) p-1 shadow-lg">
      <input
        ref={inputRef}
        autoFocus
        value={text}
        placeholder="Find"
        aria-label="Find in the terminal"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            step(!event.shiftKey);
          } else if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
        }}
        className="h-6 w-44 rounded border border-(--c-343a46) bg-(--c-111318) px-2 text-xs text-(--c-e5e7eb) outline-none focus:border-blue-500"
      />
      <span aria-live="polite" className="min-w-16 text-center text-[11px] text-(--c-737d8d)">{count}</span>
      <button type="button" onClick={() => step(true)} disabled={!text} title="Previous (Enter)" className={buttonClass}>
        <ChevronUp size={13} />
      </button>
      <button type="button" onClick={() => step(false)} disabled={!text} title="Next (Shift+Enter)" className={buttonClass}>
        <ChevronDown size={13} />
      </button>
      <button type="button" onClick={onClose} title="Close (Esc)" className={buttonClass}>
        <X size={13} />
      </button>
    </div>
  );
}
