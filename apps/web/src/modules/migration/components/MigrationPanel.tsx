import type { MigrationMapping, MigrationRunSummary } from '@tiger-developer-platform/contracts';
import { useState, type MouseEvent, type ReactNode } from 'react';

import ContextMenu from '../../../core/components/ContextMenu';
import { Download, Ellipsis, History, Plus, Upload } from '../../../core/icons';
import type { MenuEntry } from '../../../core/lib/menu';
import { countText } from '../lib/migration';
import { isGoing } from '../useMigrationCatalog';
import { RunStatus } from './RunStatus';

/** Runs shown in the panel; the history has them all. */
const RECENT = 8;

interface MigrationPanelProps {
  mappings: MigrationMapping[] | null;
  runs: MigrationRunSummary[] | null;
  error: string | null;
  activeRunId: string | null;
  onNew: () => void;
  onHistory: () => void;
  onImport: () => void;
  onExportAll: () => void;
  onOpenRun: (run: MigrationRunSummary) => void;
  onOpenMapping: (mapping: MigrationMapping) => void;
  onExportMapping: (mapping: MigrationMapping) => void;
  onRemoveMapping: (mapping: MigrationMapping) => void;
  onRetry: () => void;
}

const rowClass = 'flex min-w-0 flex-1 items-start gap-2 py-1.5 pl-3 text-left text-xs outline-none';

/** The last runs and the saved mappings; below them what else can be done. */
export default function MigrationPanel(props: MigrationPanelProps) {
  const { mappings, runs, error, activeRunId } = props;
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  // Those that are running come first.
  const recent = [...(runs ?? [])].sort((a, b) => Number(isGoing(b)) - Number(isGoing(a))).slice(0, RECENT);

  const openMenu = (event: MouseEvent, mapping: MigrationMapping) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      items: [
        { label: 'Open', onSelect: () => props.onOpenMapping(mapping) },
        { label: 'Export…', onSelect: () => props.onExportMapping(mapping) },
        { separator: true },
        { label: 'Delete', onSelect: () => props.onRemoveMapping(mapping) },
      ],
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {error && (
          <div className="px-4 py-3 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={props.onRetry} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">Try again</button>
          </div>
        )}
        <Section title="Recent runs">
          {runs?.length === 0 && <Empty>Nothing was run yet.</Empty>}
          {recent.map((run) => (
            <button key={run.id} type="button" onClick={() => props.onOpenRun(run)} title={`${run.sourceName} → ${run.targetName}`} className={`${rowClass} w-full pr-3 hover:bg-(--c-202530) focus-visible:bg-(--c-202530) ${run.id === activeRunId ? 'bg-(--c-252a34)' : ''}`}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-(--c-d5d8df)">{run.name}</span>
                <span className="block truncate text-[11px] text-(--c-737d8d)">
                  <RunStatus status={run.status} /> · {countText(run.rows)} rows · {new Date(run.startedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </span>
              </span>
            </button>
          ))}
        </Section>
        <Section title="Saved mappings">
          {mappings?.length === 0 && <Empty>Save a migration under a name with its Mappings button, to use it again.</Empty>}
          {mappings?.map((mapping) => (
            <div key={mapping.id} onContextMenu={(event) => openMenu(event, mapping)} className="group flex items-center pr-2 hover:bg-(--c-202530) focus-within:bg-(--c-202530)">
              <button type="button" onClick={() => props.onOpenMapping(mapping)} className={rowClass}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-(--c-d5d8df)">{mapping.name}</span>
                  <span className="block truncate text-[11px] text-(--c-737d8d)">{mapping.sourceType} → {mapping.targetType} · {mapping.tables} table{mapping.tables === 1 ? '' : 's'}</span>
                </span>
              </button>
              <button type="button" aria-label={`Actions for ${mapping.name}`} onClick={(event) => openMenu(event, mapping)} className="shrink-0 rounded p-0.5 text-(--c-626b7a) opacity-0 hover:bg-(--c-2b303b) hover:text-white focus:opacity-100 group-hover:opacity-100">
                <Ellipsis size={14} />
              </button>
            </div>
          ))}
        </Section>
      </div>
      <div className="grid shrink-0 grid-cols-4 gap-1 border-t border-(--c-292d36) p-1.5">
        <Tool icon={<Plus size={15} />} label="New" title="Copy tables to another database" onClick={props.onNew} />
        <Tool icon={<History size={15} />} label="History" title="Everything that was run" onClick={props.onHistory} />
        <Tool icon={<Upload size={15} />} label="Import" title="Add mappings and runs from a file" onClick={props.onImport} />
        <Tool icon={<Download size={15} />} label="Export" title="Save all mappings to a file. Runs are exported from the history." disabled={!mappings?.length} onClick={props.onExportAll} />
      </div>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="pt-2">
    <h3 className="px-3 pb-1 text-[11px] font-medium text-(--c-737d8d)">{title}</h3>
    {children}
  </section>
);

const Empty = ({ children }: { children: ReactNode }) => <p className="px-3 py-1 text-[11px] leading-5 text-(--c-626b7a)">{children}</p>;

const Tool = ({ icon, label, title, disabled, onClick }: { icon: ReactNode; label: string; title: string; disabled?: boolean; onClick: () => void }) => (
  <button type="button" title={title} disabled={disabled} onClick={onClick} className="flex flex-col items-center gap-0.5 rounded-md py-1.5 text-gray-500 hover:bg-(--c-252a34) hover:text-gray-200 disabled:opacity-40">
    {icon}
    <span className="text-[10px]">{label}</span>
  </button>
);
