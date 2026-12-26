import { useEffect, useState, type MouseEvent } from 'react';
import type { LoadPlan } from '@tiger-developer-platform/contracts';
import { failedRate, runOutcome } from '@tiger-developer-platform/http-engine/load-report';

import ContextMenu from '../../../core/components/ContextMenu';
import { ChevronDown, ChevronRight, Ellipsis, Gauge, Loader2, Plus, Search, Upload, X } from '../../../core/icons';
import type { MenuEntry } from '../../../core/lib/menu';
import type { LoadCatalog } from '../useLoadCatalog';
import PlanSteps from './PlanSteps';

export interface LoadPlansActions {
  open: (plan: LoadPlan) => void;
  run: (plan: LoadPlan) => void;
  create: () => Promise<string | null>;
  /** Creates a collection, a plan and a load test from a JMeter test plan. */
  importJMeter: () => void;
  rename: (plan: LoadPlan, name: string) => void;
  duplicate: (plan: LoadPlan) => void;
  /** Saves a file that the command line tool runs. */
  exportRun: (plan: LoadPlan) => void;
  remove: (plan: LoadPlan) => void;
}

interface LoadPlansPanelProps {
  plans: LoadPlan[] | null;
  catalog: LoadCatalog;
  error: string | null;
  /** Plan of the active tab. */
  activeId: string | null;
  /** Plans with a run going on. */
  runningIds: Set<string>;
  dirtyIds: Set<string>;
  actions: LoadPlansActions;
  onRetry: () => void;
}

const rowClass =
  'group flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530)';
const iconButtonClass =
  'shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white group-hover:opacity-100 focus:opacity-100';

function lastRunText(plan: LoadPlan): string {
  const run = plan.lastRun;
  if (!run) return 'Not run yet';
  const when = new Date(run.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  // Failures come before the time: "95% under" next to the outcome read as a pass rate.
  const failed = failedRate(run.totals);
  return `${runOutcome(run).label} · ${failed ? `${failed < 0.1 ? '<0.1' : failed.toFixed(1)}% failed` : 'no failures'} · p95 ${Math.round(run.totals.p95)} ms · ${when}`;
}

/** Saved load tests, with their last result. */
export default function LoadPlansPanel({ plans, catalog, error, activeId, runningIds, dirtyIds, actions, onRetry }: LoadPlansPanelProps) {
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const reloadCatalog = catalog.reload;
  // The panel is mounted when it is shown: scenarios may have changed in the HTTP client since.
  useEffect(() => {
    void reloadCatalog();
  }, [reloadCatalog]);

  const toggle = (id: string, open = !expanded.has(id)) => {
    const next = new Set(expanded);
    if (open) next.add(id);
    else next.delete(id);
    setExpanded(next);
  };

  const needle = search.trim().toLowerCase();
  const shown = (plans ?? []).filter((plan) => !needle || plan.name.toLowerCase().includes(needle));

  const openMenu = (event: MouseEvent, plan: LoadPlan) => {
    event.preventDefault();
    event.stopPropagation();
    const rect = event.type === 'click' ? (event.currentTarget as HTMLElement).getBoundingClientRect() : null;
    setMenu({
      x: rect ? rect.left : event.clientX,
      y: rect ? rect.bottom + 2 : event.clientY,
      items: [
        { label: 'Open', onSelect: () => actions.open(plan) },
        { label: 'Run', onSelect: () => actions.run(plan) },
        { separator: true },
        { label: 'Rename', shortcut: 'F2', onSelect: () => setRenaming(plan.id) },
        { label: 'Duplicate', onSelect: () => actions.duplicate(plan) },
        { label: 'Export for Command Line…', onSelect: () => actions.exportRun(plan) },
        { separator: true },
        { label: 'Delete', onSelect: () => actions.remove(plan) },
      ],
    });
  };

  const create = async () => {
    const id = await actions.create();
    if (id) setRenaming(id);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-(--c-2b303b) bg-(--c-111318) px-2">
          <Search size={13} className="shrink-0 text-(--c-626b7a)" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearch('');
            }}
            placeholder="Search load tests"
            aria-label="Search load tests"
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
          title="New load test"
          aria-label="New load test"
          className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-(--c-292e39)"
        >
          <Plus size={15} />
        </button>
        <button
          type="button"
          onClick={actions.importJMeter}
          title="Import a JMeter test plan (.jmx)"
          aria-label="Import a JMeter test plan"
          className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-(--c-292e39)"
        >
          <Upload size={15} />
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
        {plans && plans.length === 0 && (
          <div className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">
            A load test runs a scenario of the HTTP client with many virtual users at once and measures response times, throughput and
            errors.
            <button
              type="button"
              onClick={() => void create()}
              className="mx-auto mt-3 flex items-center gap-1 rounded-md border border-(--c-343a46) px-2.5 py-1 text-(--c-d1d5db) hover:bg-(--c-252a34)"
            >
              <Plus size={12} />
              New load test
            </button>
            <button
              type="button"
              onClick={actions.importJMeter}
              className="mx-auto mt-2 flex items-center gap-1 rounded-md px-2.5 py-1 text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-white"
            >
              <Upload size={12} />
              Import JMeter test plan
            </button>
          </div>
        )}
        {plans && plans.length > 0 && shown.length === 0 && <p className="px-4 py-6 text-center text-xs text-(--c-626b7a)">No load test matches.</p>}
        <ul aria-label="Load tests">
          {shown.map((plan) => {
            const active = plan.id === activeId;
            const run = plan.lastRun;
            const status = runningIds.has(plan.id) ? 'running' : !run ? 'none' : runOutcome(run).tone;
            return (
              <li key={plan.id}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-current={active}
                  aria-expanded={expanded.has(plan.id)}
                  className={`${rowClass} cursor-pointer ${active ? 'bg-blue-500/10' : ''}`}
                  onClick={() => actions.open(plan)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') actions.open(plan);
                    if (event.key === 'F2') setRenaming(plan.id);
                    if (event.key === 'ArrowRight') toggle(plan.id, true);
                    if (event.key === 'ArrowLeft') toggle(plan.id, false);
                  }}
                  onContextMenu={(event) => openMenu(event, plan)}
                  title={plan.name}
                >
                  <button
                    type="button"
                    tabIndex={-1}
                    title={expanded.has(plan.id) ? 'Hide the steps' : 'Show the steps'}
                    aria-label={`${expanded.has(plan.id) ? 'Hide' : 'Show'} the steps of ${plan.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggle(plan.id);
                    }}
                    className="-ml-1.5 -mr-1 shrink-0 rounded p-0.5 text-(--c-737d8d) hover:bg-(--c-2b303b) hover:text-white"
                  >
                    {expanded.has(plan.id) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  </button>
                  <span className="relative shrink-0">
                    <Gauge size={14} className="text-orange-300/90" />
                    {status !== 'none' && (
                      <span
                        className={`absolute -bottom-0.5 -right-0.5 h-1.5 w-1.5 rounded-full ring-2 ring-(--c-171a21) ${
                          status === 'running' ? 'bg-blue-400' : status === 'bad' ? 'bg-red-400' : status === 'warn' ? 'bg-amber-400' : 'bg-emerald-400'
                        }`}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    {renaming === plan.id ? (
                      <input
                        autoFocus
                        defaultValue={plan.name}
                        aria-label="Name"
                        onFocus={(event) => event.target.select()}
                        onClick={(event) => event.stopPropagation()}
                        onKeyDown={(event) => {
                          event.stopPropagation();
                          if (event.key === 'Enter') event.currentTarget.blur();
                          if (event.key === 'Escape') {
                            event.currentTarget.value = plan.name;
                            event.currentTarget.blur();
                          }
                        }}
                        onBlur={(event) => {
                          const name = event.target.value.trim();
                          setRenaming(null);
                          if (name && name !== plan.name) actions.rename(plan, name);
                        }}
                        className="h-5 w-full rounded border border-blue-500 bg-(--c-111318) px-1 text-xs text-white outline-none"
                      />
                    ) : (
                      <span className={`block truncate ${active ? 'text-white' : 'text-(--c-d1d5db)'}`}>{plan.name}</span>
                    )}
                    <span
                      className={`block truncate text-[10.5px] ${
                        status === 'bad' ? 'text-red-300/80' : status === 'warn' ? 'text-amber-300/80' : status === 'good' ? 'text-(--c-737d8d)' : 'text-(--c-626b7a)'
                      }`}
                    >
                      {status === 'running' ? 'Running…' : lastRunText(plan)}
                    </span>
                  </span>
                  {status === 'running' && <Loader2 size={12} className="shrink-0 animate-spin text-blue-400" />}
                  {dirtyIds.has(plan.id) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />}
                  <button type="button" title="More actions" aria-label={`Actions for ${plan.name}`} className={iconButtonClass} onClick={(event) => openMenu(event, plan)}>
                    <Ellipsis size={13} />
                  </button>
                </div>
                {expanded.has(plan.id) && <PlanSteps scenarioId={plan.scenarioId} environmentId={plan.config.environment} catalog={catalog} />}
              </li>
            );
          })}
        </ul>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
