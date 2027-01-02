import type { ServerLogLevel } from '@tiger-developer-platform/contracts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Segmented } from '../../../core/components/settingsControls';
import { ArrowDown, Eraser, Search } from '../../../core/icons';
import { serversApi } from '../api';
import { addPage, EMPTY_LOG, filterLines, type LogFilter } from '../lib/log';
import { CopyButton, iconButtonClass } from './ui';

const INTERVAL_MS = 400;
const LINE_HEIGHT = 18;
const PADDING = 8;
/** Lines drawn above and below the visible ones. */
const MARGIN = 20;

const COLORS: Record<ServerLogLevel, string> = { app: 'text-blue-400', debug: 'text-(--c-626b7a)', info: 'text-(--c-aab1bd)', warning: 'text-amber-400', error: 'text-red-400' };

interface LogViewProps {
  serverId: string;
  /** Nothing is asked for while the tab is hidden. */
  visible: boolean;
}

/** What the server writes, as it comes. Only the lines on screen are drawn. */
export default function LogView({ serverId, visible }: LogViewProps) {
  const [log, setLog] = useState(EMPTY_LOG);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<LogFilter>('all');
  const [text, setText] = useState('');
  const [clearedAt, setClearedAt] = useState(0);
  /** Stays at the end until the user scrolls up. */
  const [follow, setFollow] = useState(true);
  const [view, setView] = useState({ top: 0, height: 600 });
  const box = useRef<HTMLDivElement>(null);
  const next = useRef(0);

  useEffect(() => {
    if (!visible) return;
    const abort = new AbortController();
    let timer = 0;
    const ask = async () => {
      let again = INTERVAL_MS;
      try {
        const page = await serversApi.log(serverId, next.current, abort.signal);
        if (abort.signal.aborted) return;
        // There is more when a page is full.
        if (page.lines.length >= 5000) again = 0;
        if (page.next < next.current) setClearedAt(0);
        next.current = page.next;
        setLog((before) => addPage(before, page));
        setError(null);
      } catch (failure) {
        if (abort.signal.aborted) return;
        setError(errorMessage(failure, 'The log could not be read.'));
        again = 3000;
      }
      timer = window.setTimeout(() => void ask(), again);
    };
    void ask();
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [serverId, visible]);

  const lines = useMemo(() => filterLines(log.lines, filter, text, clearedAt), [log, filter, text, clearedAt]);

  useLayoutEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines, follow, view.height]);
  useEffect(() => {
    const element = box.current!;
    const observer = new ResizeObserver(() => setView((before) => (before.height === element.clientHeight ? before : { ...before, height: element.clientHeight })));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const first = Math.max(0, Math.floor(view.top / LINE_HEIGHT) - MARGIN);
  const shown = lines.slice(first, first + Math.ceil(view.height / LINE_HEIGHT) + 2 * MARGIN);
  const narrowed = filter !== 'all' || text.trim() !== '';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3">
        <div className="flex h-7 w-56 min-w-0 items-center gap-1.5 rounded border border-(--c-2b303b) bg-(--c-171b24) px-2 focus-within:border-blue-500">
          <Search size={12} className="shrink-0 text-(--c-626b7a)" />
          <input value={text} onChange={(event) => setText(event.target.value)} placeholder="Filter the log" aria-label="Filter the log" className="min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5260)" />
        </div>
        <Segmented<LogFilter> compact label="Level" value={filter} onChange={setFilter} options={[['all', 'All'], ['warnings', 'Warnings'], ['errors', 'Errors']]} />
        <span className="ml-auto shrink-0 text-[11px] tabular-nums text-(--c-626b7a)">{narrowed ? `${lines.length.toLocaleString('en')} of ${log.lines.length.toLocaleString('en')} lines` : `${lines.length.toLocaleString('en')} ${lines.length === 1 ? 'line' : 'lines'}`}</span>
        <CopyButton label="Copy the lines shown" text={() => lines.map((line) => line.text).join('\n')} />
        <button type="button" title="Clear the view; the file is kept" aria-label="Clear the view" onClick={() => setClearedAt(log.next)} className={iconButtonClass}>
          <Eraser size={13} />
        </button>
      </div>
      {error && <p role="alert" className="shrink-0 border-b border-red-500/30 bg-red-500/10 px-3 py-1.5 text-xs text-red-300">{error}</p>}
      <div className="relative min-h-0 flex-1">
        <div
          ref={box}
          role="log"
          aria-label="Server log"
          aria-live="off"
          tabIndex={0}
          onScroll={(event) => {
            const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
            setView((before) => ({ ...before, top: scrollTop }));
            setFollow(scrollHeight - scrollTop - clientHeight < LINE_HEIGHT);
          }}
          className="h-full overflow-auto bg-(--c-0f1117) font-mono text-[11.5px] outline-none"
        >
          <div className="relative w-max min-w-full" style={{ height: lines.length * LINE_HEIGHT + 2 * PADDING }}>
            <div className="w-max min-w-full px-3" style={{ transform: `translateY(${first * LINE_HEIGHT + PADDING}px)` }}>
              {shown.map((line) => (
                <div key={line.seq} className={`whitespace-pre ${COLORS[line.level]}`} style={{ height: LINE_HEIGHT, lineHeight: `${LINE_HEIGHT}px` }}>{line.text || ' '}</div>
              ))}
            </div>
          </div>
        </div>
        {lines.length === 0 && <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-(--c-626b7a)">{log.lines.length ? 'No line matches.' : 'Nothing was logged yet.'}</p>}
        {!follow && lines.length > 0 && (
          <button type="button" onClick={() => setFollow(true)} className="absolute bottom-4 right-6 flex items-center gap-1.5 rounded-full border border-(--c-303541) bg-(--c-202530) px-3 py-1.5 text-xs text-(--c-d5d8df) shadow-lg hover:text-white">
            <ArrowDown size={12} />
            Latest
          </button>
        )}
      </div>
    </div>
  );
}
