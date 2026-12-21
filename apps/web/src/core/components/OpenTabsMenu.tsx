import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Search, X } from '../icons';
import type { BaseTab, TabPresentation } from '../workbench/types';

interface OpenTabsMenuProps {
  /** Right edge and bottom of the button that opened it (viewport coordinates). */
  anchor: { right: number; bottom: number };
  tabs: BaseTab[];
  present: (tab: BaseTab) => TabPresentation;
  activeTabId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onDismiss: () => void;
}

const MARGIN = 6;

/** Every open tab in a searchable list: for when the tab bar cannot show them all. */
export default function OpenTabsMenu({ anchor, tabs, present, activeTabId, onSelect, onClose, onDismiss }: OpenTabsMenuProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return tabs.filter((tab) => {
      const { label, tooltip } = present(tab);
      const text = `${label} ${tooltip}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [tabs, present, query]);

  const [highlight, setHighlight] = useState(() => Math.max(0, tabs.findIndex((tab) => tab.id === activeTabId)));
  const current = Math.min(highlight, shown.length - 1);

  // Opens below the button, right-aligned, kept inside the window.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const { width } = panel.getBoundingClientRect();
    setPosition({
      left: Math.max(MARGIN, Math.min(anchor.right - width, window.innerWidth - width - MARGIN)),
      top: anchor.bottom + 4,
    });
  }, [anchor]);

  useEffect(() => {
    const close = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onDismiss();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [onDismiss]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const choose = (tab: BaseTab | undefined) => {
    if (!tab) return;
    onSelect(tab.id);
    onDismiss();
  };

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Open tabs"
      className="fixed z-50 flex w-[340px] max-w-[calc(100vw-12px)] flex-col overflow-hidden rounded-lg border border-(--c-343a46) bg-(--c-1a1e27) shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
      style={position ?? { left: -9999, top: -9999 }}
    >
      <div className="flex items-center gap-2 border-b border-(--c-2b303b) px-2.5">
        <Search size={13} className="shrink-0 text-(--c-737d8d)" />
        <input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setHighlight((current + 1) % Math.max(1, shown.length));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setHighlight((current - 1 + shown.length) % Math.max(1, shown.length));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              choose(shown[current]);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              onDismiss();
            }
          }}
          placeholder={`Search ${tabs.length} open tabs`}
          aria-label="Search open tabs"
          className="h-9 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-737d8d)"
        />
      </div>
      <ul ref={listRef} role="listbox" aria-label="Open tabs" className="max-h-[min(420px,60vh)] overflow-y-auto p-1">
        {shown.length === 0 && <li className="px-2.5 py-3 text-center text-xs text-(--c-737d8d)">No open tab matches.</li>}
        {shown.map((tab, index) => {
          const presentation = present(tab);
          const active = tab.id === activeTabId;
          return (
            <li
              key={tab.id}
              data-index={index}
              role="option"
              aria-selected={active}
              title={presentation.tooltip}
              onMouseMove={() => setHighlight(index)}
              onClick={() => choose(tab)}
              className={`group flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-xs ${
                index === current ? 'bg-(--c-292e39) text-white' : 'text-(--c-aab1bd)'
              }`}
            >
              <span aria-hidden className={`h-4 w-0.5 shrink-0 rounded ${active ? 'bg-blue-500' : 'bg-transparent'}`} />
              <span className="flex w-7 shrink-0 justify-center">{presentation.icon}</span>
              <span className={`min-w-0 flex-1 truncate ${active ? 'font-medium text-white' : ''}`}>{presentation.label}</span>
              {presentation.environment && (
                <span
                  className="shrink-0 rounded px-1 text-[9px] font-semibold leading-4 tracking-wide"
                  style={{ color: presentation.environment.color, background: `${presentation.environment.color}26` }}
                >
                  {presentation.environment.short}
                </span>
              )}
              {presentation.markers}
              {!tab.pinned && (
                <button
                  type="button"
                  aria-label={`Close ${presentation.label}`}
                  title="Close tab"
                  onClick={(event) => {
                    event.stopPropagation();
                    onClose(tab.id);
                  }}
                  className={`shrink-0 rounded p-0.5 text-gray-500 hover:bg-(--c-343a46) hover:text-white ${
                    index === current ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <X size={12} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>,
    document.body,
  );
}
