import type { Project, RunConfiguration } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import ContextMenu from '../../../core/components/ContextMenu';
import { ChevronDown, Loader2, Play, RefreshCw, Square } from '../../../core/icons';
import { formatShortcut, type MenuEntry } from '../../../core/lib/menu';
import type { Runs } from '../useRuns';

interface RunBarProps {
  runs: Runs;
  projects: Project[];
  runKey?: string;
  stopKey?: string;
  onRun: (configuration: RunConfiguration) => void;
  onStop: (configuration: RunConfiguration) => void;
  onShow: (configuration: RunConfiguration) => void;
  onEdit: () => void;
}

const buttonClass = 'shrink-0 rounded p-1.5 hover:bg-(--c-252a34) disabled:pointer-events-none disabled:opacity-40';
const hint = (text: string, key?: string) => (key ? `${text} (${formatShortcut(key)})` : text);

/** Chooses, runs and stops a program. */
export default function RunBar({ runs, projects, runKey, stopKey, onRun, onStop, onShow, onEdit }: RunBarProps) {
  const { selected, configurations, runOf } = runs;
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const run = selected && runOf(selected.id);
  const live = run !== null && run !== undefined && run.state !== 'ended';

  // The codes of a program that was asked to end.
  const stopped = run?.exitCode === 143 || run?.exitCode === 130;

  const openMenu = (button: HTMLElement) => {
    const { left, bottom } = button.getBoundingClientRect();
    const items: MenuEntry[] = projects.flatMap((project) => {
      const own = configurations.filter((item) => item.projectId === project.id);
      return own.map((item): MenuEntry => ({
        label: `${item.name}${projects.length > 1 ? ` · ${project.name}` : ''}${['building', 'running', 'stopping'].includes(runOf(item.id)?.state ?? '') ? ' ●' : ''}`,
        checked: item.id === selected?.id,
        onSelect: () => runs.select(item.id),
      }));
    });
    setMenu({ x: left, y: bottom + 2, items: [...items, ...(items.length ? [{ separator: true } as const] : []), { label: 'Edit Run Configurations…', onSelect: onEdit }] });
  };

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-(--c-292d36) p-1.5">
      <div className="flex h-7 min-w-0 flex-1 items-center rounded-md border border-(--c-343a46) text-xs hover:bg-(--c-252a34)">
        <button
          type="button"
          aria-haspopup="menu"
          aria-label="Run configuration"
          title={selected ? 'Choose what to run' : undefined}
          onClick={(event) => (selected ? openMenu(event.currentTarget.parentElement!) : onEdit())}
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-(--c-d5d8df)"
        >
          <span className={`min-w-0 flex-1 truncate ${selected ? '' : 'text-(--c-858d9b)'}`}>{selected?.name ?? 'Add a run configuration…'}</span>
          {selected && <ChevronDown size={12} className="shrink-0 text-(--c-626b7a)" />}
        </button>
        {run && (
          <button type="button" title="Show the output" onClick={() => onShow(selected)} className={`shrink-0 pr-2 text-[10px] hover:underline ${run.state === 'ended' ? (run.exitCode === 0 || stopped ? 'text-(--c-858d9b)' : 'text-red-400') : 'text-emerald-400'}`}>
            {run.state !== 'ended' ? run.state : stopped ? 'stopped' : `exit ${run.exitCode}`}
          </button>
        )}
      </div>
      <button type="button" disabled={!selected} onClick={() => selected && onRun(selected)} title={hint(live ? 'Stop it and run again' : 'Run', runKey)} aria-label={live ? 'Run again' : 'Run'} className={`${buttonClass} text-emerald-400`}>
        {live ? <RefreshCw size={14} /> : <Play size={14} />}
      </button>
      <button type="button" disabled={!live} onClick={() => selected && onStop(selected)} title={hint(run?.state === 'stopping' ? 'End it at once' : 'Stop', stopKey)} aria-label="Stop" className={`${buttonClass} ${live ? 'text-red-400' : 'text-(--c-626b7a)'}`}>
        {run?.state === 'stopping' ? <Loader2 size={14} className="animate-spin" /> : <Square size={14} />}
      </button>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
