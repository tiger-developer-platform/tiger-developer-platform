import '@xterm/xterm/css/xterm.css';
import '../terminal.css';

import type { TerminalShells } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { errorMessage } from '../../../core/api/client';
import ContextMenu from '../../../core/components/ContextMenu';
import { ChevronDown, Maximize2, Minimize2, Play, Plus, RefreshCw, Square, Terminal as TerminalIcon, X } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { fontStack } from '../../../core/lib/fonts';
import type { MenuEntry } from '../../../core/lib/menu';
import { useTheme } from '../../../core/lib/theme';
import type { PanelProps } from '../../../core/workbench/types';
import { terminalApi } from '../api';
import { configureTerminals, copySelection, followTerminals, isMac, openTerminal, selectTerminal, setTerminalActions, terminalStore, type TerminalView } from '../lib/terminalStore';
import { terminalTheme } from '../lib/terminalTheme';
import TerminalFindBar from './TerminalFindBar';

const buttonClass = 'shrink-0 rounded p-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-white';

/** About how many characters fit, so that a new shell starts with nearly its final size. */
function measureSize(area: HTMLElement | null, font: string, fontSize: number) {
  const context = document.createElement('canvas').getContext('2d');
  if (!area?.clientWidth || !context) return { cols: 80, rows: 24 };
  context.font = `${fontSize}px ${font}`;
  return {
    cols: Math.max(20, Math.min(1000, Math.floor((area.clientWidth - 30) / context.measureText('W').width))),
    rows: Math.max(4, Math.min(1000, Math.floor((area.clientHeight - 8) / (fontSize * 1.2)))),
  };
}

/** Terminals in tabs; they go on while the panel is hidden. */
export default function TerminalPanel({ settings, visible, focusRequest, request, maximized, onToggleMaximized, onHide, openSettings }: PanelProps) {
  const { views, activeId, ready } = useSyncExternalStore(terminalStore.subscribe, terminalStore.getSnapshot);
  const active = views.find((view) => view.info.id === activeId) ?? null;
  const theme = useTheme();
  const areaRef = useRef<HTMLDivElement>(null);
  const [shells, setShells] = useState<TerminalShells | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [finding, setFinding] = useState(false);
  const { shell, folder, fontSize, scrollback, cursor, cursorBlink, copyOnSelect } = settings.terminal;
  const font = fontStack(settings.fonts.terminal, 'terminal');

  useEffect(followTerminals, []);

  const fitActive = useCallback(() => {
    const { views: all, activeId: id } = terminalStore.getSnapshot();
    const view = all.find((item) => item.info.id === id);
    if (view?.term.element && view.element.clientWidth > 0) view.fit.fit();
  }, []);

  useEffect(() => {
    // In the next frame, when the page has the colors of a theme that has just been chosen.
    const frame = requestAnimationFrame(() => {
      configureTerminals(
        { theme: terminalTheme(theme), fontFamily: font, fontSize, scrollback, cursorStyle: cursor, cursorBlink, minimumContrastRatio: 4.5 },
        { copyOnSelect },
      );
      fitActive();
    });
    return () => cancelAnimationFrame(frame);
  }, [theme, font, fontSize, scrollback, cursor, cursorBlink, copyOnSelect, fitActive]);

  const open = useCallback(
    async (chosen: string, inFolder = folder) => {
      setError(null);
      try {
        await openTerminal(chosen, inFolder, measureSize(areaRef.current, font, fontSize));
      } catch (failure) {
        setError(errorMessage(failure, 'The terminal could not be opened.'));
      }
    },
    [folder, font, fontSize],
  );

  /** The last request that was answered. */
  const opened = useRef(0);
  // The first one opens with the panel. Only when it is shown: closing the last one hides it.
  const openFirst = useRef(() => undefined as void);
  useEffect(() => {
    openFirst.current = () => {
      if (request && request.id !== opened.current) {
        opened.current = request.id;
        if ('terminalId' in request) selectTerminal(request.terminalId);
        else void open(shell, request.folder);
      } else if (terminalStore.getSnapshot().views.length === 0) void open(shell);
    };
  });
  useEffect(() => {
    if (!visible || !ready) return;
    const timer = setTimeout(() => openFirst.current());
    return () => clearTimeout(timer);
  }, [visible, ready, request]);

  const hide = useRef(onHide);
  useEffect(() => {
    hide.current = onHide;
  });
  const count = views.length;
  const countBefore = useRef(0);
  useEffect(() => {
    if (countBefore.current > 0 && count === 0) hide.current();
    countBefore.current = count;
  }, [count]);

  // Shows the chosen terminal. xterm measures its letters when it opens, so only in a visible panel.
  const shown = active?.element;
  const started = useRef(false);
  useEffect(() => {
    const area = areaRef.current;
    if (!visible || !area || !shown) return;
    const view = terminalStore.getSnapshot().views.find((item) => item.element === shown);
    if (!view) return;
    area.replaceChildren(shown);
    if (!view.term.element) view.term.open(shown);
    fitActive();
    // Not when the app starts with the panel open: the user may want to go on elsewhere.
    if (focusRequest > 0 || started.current) view.term.focus();
    started.current = true;
  }, [visible, shown, focusRequest, fitActive]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const observer = new ResizeObserver(() => requestAnimationFrame(fitActive));
    observer.observe(area);
    return () => observer.disconnect();
  }, [fitActive]);

  /** Closes terminals; a program that runs in one is asked about first. */
  const close = async (targets: TerminalView[]) => {
    const ids = new Set(targets.map(({ info }) => info.id));
    const running = (await terminalApi.running().catch(() => [])).filter(({ id }) => ids.has(id));
    if (
      running.length > 0 &&
      !(await confirmDialog({
        title: ids.size > 1 ? 'Close terminals' : 'Close terminal',
        message: `${running.map(({ name, program }) => `"${program}" is running in ${name}.`).join('\n')}\n\nClosing the terminal ends it.`,
        confirmLabel: 'Close',
        danger: true,
      }))
    ) {
      active?.term.focus();
      return;
    }
    for (const id of ids) await terminalApi.close(id).catch(() => undefined);
  };

  useEffect(() => {
    setTerminalActions((action, id) => {
      const view = terminalStore.getSnapshot().views.find(({ info }) => info.id === id);
      if (action === 'find') setFinding(true);
      else if (view) void close([view]);
    });
  });

  const rerun = async ({ info }: TerminalView) => {
    setError(null);
    try {
      selectTerminal((await terminalApi.restart(info.id)).id);
    } catch (failure) {
      setError(errorMessage(failure, 'It could not be run.'));
    }
  };

  const rename = async (commit: boolean) => {
    const change = renaming;
    setRenaming(null);
    if (commit && change?.name.trim()) await terminalApi.rename(change.id, change.name.trim()).catch(() => undefined);
    active?.term.focus();
  };

  const paste = (view: TerminalView) => {
    view.term.focus();
    if (window.desktopAPI?.windowCommand) window.desktopAPI.windowCommand('paste');
    else void navigator.clipboard.readText().then((text) => view.term.paste(text)).catch(() => undefined);
  };

  const showShells = async (button: HTMLElement) => {
    const { left, bottom } = button.getBoundingClientRect();
    try {
      const list = await terminalApi.shells();
      setShells(list);
      const defaultId = list.shells.some(({ id }) => id === shell) ? shell : list.defaultId;
      setMenu({
        x: left,
        y: bottom + 2,
        items: [
          ...list.shells.map((item): MenuEntry => ({ label: item.id === defaultId ? `${item.name} (Default)` : item.name, onSelect: () => void open(item.id) })),
          { separator: true },
          { label: 'Terminal Settings…', onSelect: () => openSettings('terminal') },
        ],
      });
    } catch (failure) {
      setError(errorMessage(failure, 'The shells of this computer could not be listed.'));
    }
  };

  const tabMenu = (view: TerminalView): MenuEntry[] => [
    { label: 'Rename…', onSelect: () => setRenaming({ id: view.info.id, name: view.info.name }) },
    { separator: true },
    { label: 'Close', onSelect: () => void close([view]) },
    { label: 'Close Others', disabled: views.length < 2, onSelect: () => void close(views.filter((item) => item !== view)) },
    { label: 'Close All', onSelect: () => void close(views) },
  ];

  const areaMenu = (view: TerminalView): MenuEntry[] => [
    { label: 'Copy', shortcut: isMac ? 'Ctrl+C' : undefined, disabled: !view.term.hasSelection(), onSelect: () => copySelection(view.term) },
    { label: 'Paste', shortcut: 'Ctrl+V', onSelect: () => paste(view) },
    { label: 'Select All', onSelect: () => view.term.selectAll() },
    { separator: true },
    { label: 'Find…', shortcut: 'Ctrl+F', onSelect: () => setFinding(true) },
    { label: 'Clear', shortcut: isMac ? 'Ctrl+K' : undefined, onSelect: () => view.term.clear() },
    { separator: true },
    { label: 'Close Terminal', onSelect: () => void close([view]) },
  ];

  const shellName = shells?.shells.find(({ id }) => id === (shell || shells.defaultId))?.name;

  return (
    <div data-terminal className="flex h-full flex-col bg-(--c-111318)">
      <div className="flex h-8 shrink-0 items-center border-b border-(--c-292d36) bg-(--c-171a21)">
        <div role="tablist" aria-label="Terminals" className="flex h-full min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
          {views.map((view) => {
            const { id, name, shellPath } = view.info;
            const selected = view === active;
            return (
              <div
                key={id}
                role="tab"
                aria-selected={selected}
                tabIndex={0}
                title={`${view.title || shellPath}\nDouble-click to rename`}
                onClick={() => {
                  selectTerminal(id);
                  if (renaming?.id !== id) view.term.focus();
                }}
                onDoubleClick={() => setRenaming({ id, name })}
                onContextMenu={(event) => {
                  event.preventDefault();
                  selectTerminal(id);
                  setMenu({ x: event.clientX, y: event.clientY, items: tabMenu(view) });
                }}
                onKeyDown={(event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    selectTerminal(id);
                    view.term.focus();
                  } else if (event.key === 'F2') setRenaming({ id, name });
                }}
                onMouseDown={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  void close([view]);
                }}
                className={`group relative flex h-full max-w-[200px] shrink-0 cursor-pointer select-none items-center gap-1.5 border-r border-(--c-292d36) pl-2.5 pr-1.5 text-xs outline-none focus-visible:bg-(--c-1c2029) ${
                  selected ? 'bg-(--c-111318) text-white' : 'text-gray-500 hover:bg-(--c-1c2029) hover:text-gray-300'
                }`}
              >
                {selected && <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-blue-500" />}
                {view.info.task ? <Play size={11} className={`shrink-0 ${view.info.exit ? '' : 'text-emerald-400'}`} /> : <TerminalIcon size={12} className="shrink-0" />}
                {renaming?.id === id ? (
                  <input
                    autoFocus
                    value={renaming.name}
                    aria-label="Terminal name"
                    maxLength={100}
                    onFocus={(event) => event.target.select()}
                    onChange={(event) => setRenaming({ id, name: event.target.value })}
                    onClick={(event) => event.stopPropagation()}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => {
                      event.stopPropagation();
                      if (event.key === 'Enter') void rename(true);
                      if (event.key === 'Escape') void rename(false);
                    }}
                    onBlur={() => void (renaming && rename(true))}
                    className="h-6 w-32 rounded border border-blue-500 bg-(--c-171b24) px-1.5 text-xs text-(--c-e5e7eb) outline-none"
                  />
                ) : (
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                )}
                <button
                  type="button"
                  aria-label={`Close ${name}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    void close([view]);
                  }}
                  className={`shrink-0 rounded p-0.5 hover:bg-(--c-343a46) hover:text-white ${selected ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <button type="button" onClick={() => void open(shell)} title={`New terminal${shellName ? ` (${shellName})` : ''}`} aria-label="New terminal" className={`ml-1 ${buttonClass}`}>
          <Plus size={14} />
        </button>
        <button type="button" onClick={(event) => void showShells(event.currentTarget)} title="Open another shell" aria-haspopup="menu" aria-label="Open another shell" className={`-ml-1 ${buttonClass}`}>
          <ChevronDown size={12} />
        </button>
        <div className="flex-1" />
        {active?.info.task && (
          <>
            <button type="button" onClick={() => void rerun(active)} title={active.info.exit ? 'Run again' : 'Stop it and run again'} aria-label="Run again" className={buttonClass}>
              <RefreshCw size={13} />
            </button>
            <button type="button" disabled={Boolean(active.info.exit)} onClick={() => void terminalApi.stop(active.info.id).catch(() => undefined)} title="Stop; a second time ends the program at once" aria-label="Stop" className={`mr-2 disabled:opacity-40 ${active.info.exit ? '' : '!text-red-400'} ${buttonClass}`}>
              <Square size={13} />
            </button>
          </>
        )}
        <button type="button" onClick={onToggleMaximized} title={maximized ? 'Restore the panel' : 'Maximize the panel'} className={buttonClass}>
          {maximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
        <button type="button" onClick={onHide} title="Hide the panel (the terminals go on)" className={`mr-1 ${buttonClass}`}>
          <X size={14} />
        </button>
      </div>

      {error && (
        <div role="alert" className="flex shrink-0 items-start gap-2 border-b border-(--c-292d36) px-3 py-1.5 text-xs text-red-400">
          <span className="min-w-0 flex-1 whitespace-pre-wrap">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss" className="shrink-0 text-gray-500 hover:text-white">
            <X size={12} />
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {finding && active && (
          <TerminalFindBar
            key={active.info.id}
            view={active}
            onClose={() => {
              setFinding(false);
              active.term.focus();
            }}
          />
        )}
        <div
          ref={areaRef}
          className="absolute inset-y-1 left-3 right-0"
          onContextMenu={(event) => {
            event.preventDefault();
            if (active) setMenu({ x: event.clientX, y: event.clientY, items: areaMenu(active) });
          }}
        />
      </div>

      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
