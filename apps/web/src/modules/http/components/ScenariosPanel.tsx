import { useState, type MouseEvent } from 'react';
import type { HttpScenario } from '@tiger-developer-platform/contracts';

import ContextMenu from '../../../core/components/ContextMenu';
import { Ellipsis, ListChecks, Loader2, Plus, Search, X } from '../../../core/icons';
import type { MenuEntry } from '../../../core/lib/menu';

export interface ScenariosActions {
  open: (scenario: HttpScenario) => void;
  run: (scenario: HttpScenario) => void;
  create: () => Promise<string | null>;
  rename: (scenario: HttpScenario, name: string) => void;
  duplicate: (scenario: HttpScenario) => void;
  /** Saves a file that the command line tool runs. */
  exportRun: (scenario: HttpScenario) => void;
  remove: (scenario: HttpScenario) => void;
}

interface ScenariosPanelProps {
  scenarios: HttpScenario[] | null;
  error: string | null;
  /** Scenario of the active tab. */
  activeId: string | null;
  /** Scenarios with a run going on. */
  runningIds: Set<string>;
  dirtyIds: Set<string>;
  actions: ScenariosActions;
  onRetry: () => void;
}

const rowClass =
  'group flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530)';
const iconButtonClass =
  'shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white group-hover:opacity-100 focus:opacity-100';

function lastRunText(scenario: HttpScenario): string {
  const run = scenario.lastRun;
  if (!run) return 'Not run yet';
  const when = new Date(run.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `${run.steps - run.failedSteps}/${run.steps} passed · ${when}`;
}

/** Saved test scenarios, with their last result. */
export default function ScenariosPanel({ scenarios, error, activeId, runningIds, dirtyIds, actions, onRetry }: ScenariosPanelProps) {
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const needle = search.trim().toLowerCase();
  const shown = (scenarios ?? []).filter((scenario) => !needle || scenario.name.toLowerCase().includes(needle));

  const openMenu = (event: MouseEvent, scenario: HttpScenario) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.type === 'click' ? (event.currentTarget as HTMLElement).getBoundingClientRect() : null;
    setMenu({
      x: rect ? rect.left : event.clientX,
      y: rect ? rect.bottom + 2 : event.clientY,
      items: [
        { label: 'Open', onSelect: () => actions.open(scenario) },
        { label: 'Run', onSelect: () => actions.run(scenario) },
        { separator: true },
        { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(scenario.id) },
        { label: 'Duplicate', onSelect: () => actions.duplicate(scenario) },
        { label: 'Export for Command Line…', onSelect: () => actions.exportRun(scenario) },
        { separator: true },
        { label: 'Delete', onSelect: () => actions.remove(scenario) },
      ],
    });
  };

  const create = async () => {
    const id = await actions.create();
    if (id) setRenaming(id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-(--c-2b303b) bg-(--c-111318) px-2">
          <Search size={13} className="shrink-0 text-(--c-626b7a)" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search scenarios"
            aria-label="Search scenarios"
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-(--c-626b7a) hover:text-white">
              <X size={12} />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => void create()}
          title="New scenario"
          aria-label="New scenario"
          className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-(--c-292e39)"
        >
          <Plus size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {error && (
          <div className="px-4 py-6 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={onRetry} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">
              Try again
            </button>
          </div>
        )}
        {scenarios && scenarios.length === 0 && (
          <div className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">
            Scenarios send saved requests in order and check each response: a login, then the calls that need its token, and so on.
            <button
              type="button"
              onClick={() => void create()}
              className="mx-auto mt-3 flex items-center gap-1 rounded-md border border-(--c-343a46) px-2.5 py-1 text-(--c-d1d5db) hover:bg-(--c-252a34)"
            >
              <Plus size={12} />
              New scenario
            </button>
          </div>
        )}
        {scenarios && scenarios.length > 0 && shown.length === 0 && <p className="px-4 py-6 text-center text-xs text-(--c-626b7a)">No scenario matches.</p>}
        <ul aria-label="Scenarios">
          {shown.map((scenario) => {
            const active = scenario.id === activeId;
            const run = scenario.lastRun;
            const status = runningIds.has(scenario.id) ? 'running' : !run ? 'none' : run.failedSteps > 0 ? 'failed' : 'passed';
            return (
              <li key={scenario.id}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-current={active}
                  className={`${rowClass} cursor-pointer ${active ? 'bg-blue-500/10' : ''}`}
                  onClick={() => actions.open(scenario)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') actions.open(scenario);
                    if (event.key === 'F2') setRenaming(scenario.id);
                  }}
                  onContextMenu={(event) => openMenu(event, scenario)}
                  title={scenario.name}
                >
                  <span className="relative shrink-0">
                    <ListChecks size={14} className="text-violet-300/90" />
                    {status !== 'none' && (
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ring-2 ring-(--c-171a21) ${
                          status === 'running' ? 'bg-blue-400' : status === 'failed' ? 'bg-red-400' : 'bg-emerald-400'
                        }`}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    {renaming === scenario.id ? (
                      <input
                        autoFocus
                        defaultValue={scenario.name}
                        aria-label="Name"
                        onFocus={(event) => event.target.select()}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') {
                            event.currentTarget.value = scenario.name;
                            event.currentTarget.blur();
                          }
                        }}
                        onBlur={(event) => {
                          const name = event.target.value.trim();
                          setRenaming(null);
                          if (name && name !== scenario.name) actions.rename(scenario, name);
                        }}
                        className="h-5 w-full rounded border border-blue-500 bg-(--c-111318) px-1 text-xs text-white outline-none"
                      />
                    ) : (
                      <span className={`block truncate ${active ? 'text-white' : 'text-(--c-d1d5db)'}`}>{scenario.name}</span>
                    )}
                    <span
                      className={`block truncate text-[10.5px] ${
                        status === 'failed' ? 'text-red-300/80' : status === 'passed' ? 'text-(--c-737d8d)' : 'text-(--c-626b7a)'
                      }`}
                    >
                      {status === 'running' ? 'Running…' : lastRunText(scenario)}
                    </span>
                  </span>
                  {status === 'running' && <Loader2 size={12} className="shrink-0 animate-spin text-blue-400" />}
                  {dirtyIds.has(scenario.id) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />}
                  <button type="button" title="More actions" aria-label={`Actions for ${scenario.name}`} className={iconButtonClass} onClick={(event) => openMenu(event, scenario)}>
                    <Ellipsis size={13} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
