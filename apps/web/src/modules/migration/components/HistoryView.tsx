import type { MigrationDefinition, MigrationRunSummary } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Segmented } from '../../../core/components/settingsControls';
import { Download, Search, Trash2, Undo2, Upload } from '../../../core/icons';
import { alertDialog, confirmDialog } from '../../../core/lib/dialogs';
import { migrationsApi } from '../api';
import { filterRuns, speedOf, totalsOf, type HistoryFilter } from '../lib/history';
import { countText, durationText } from '../lib/migration';
import { isGoing } from '../useMigrationCatalog';
import { KindIcon } from './MigrationPanel';
import { RunStatus } from './RunStatus';

interface HistoryViewProps {
  runs: MigrationRunSummary[] | null;
  error: string | null;
  onReload: () => void;
  onOpen: (run: MigrationRunSummary) => void;
  onUseAgain: (definition: MigrationDefinition) => void;
  onExport: (ids: string[]) => void;
  onImport: () => void;
}

const button = 'flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-(--c-303541) px-3 text-xs text-gray-200 hover:bg-white/5 disabled:opacity-40';

/** Everything that was run, newest first. */
export default function HistoryView({ runs, error, onReload, onOpen, onUseAgain, onExport, onImport }: HistoryViewProps) {
  const [filter, setFilter] = useState<HistoryFilter>({ text: '', kind: 'all', status: 'all' });
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const shown = filterRuns(runs ?? [], filter);
  const totals = totalsOf(shown);
  const chosen = shown.filter((run) => picked.has(run.id) && !isGoing(run));
  const ended = shown.filter((run) => !isGoing(run));
  const pick = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };

  const remove = async () => {
    const names = chosen.slice(0, 10).map((run) => run.name).join('\n') + (chosen.length > 10 ? `\nand ${chosen.length - 10} more` : '');
    if (!(await confirmDialog({ message: `Delete the record of ${chosen.length} run${chosen.length === 1 ? '' : 's'}?\n\n${names}\n\nThe data in the databases stays, also tables with old values of updates. Those can then no longer be put back from here.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      for (const run of chosen) await migrationsApi.remove(run.id);
    } catch (removeError) {
      void alertDialog(errorMessage(removeError, 'A run could not be deleted.'));
    }
    setPicked(new Set());
    onReload();
  };
  const again = async (run: MigrationRunSummary) => {
    try {
      onUseAgain((await migrationsApi.run(run.id)).definition);
    } catch (loadError) {
      void alertDialog(errorMessage(loadError, 'The run could not be loaded.'));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318) text-xs">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-(--c-292d36) bg-(--c-14171d) px-4 py-3">
        <div className="flex h-8 min-w-48 flex-1 items-center gap-2 rounded-md border border-(--c-303541) bg-(--c-1c2029) px-2">
          <Search size={13} className="shrink-0 text-gray-500" />
          <input value={filter.text} onChange={(event) => setFilter({ ...filter, text: event.target.value })} placeholder="Search names, connections and errors" aria-label="Search runs" className="min-w-0 flex-1 bg-transparent text-gray-200 outline-none" />
        </div>
        <Segmented compact label="Kind" value={filter.kind} options={[['all', 'All'], ['insert', 'Insert'], ['update', 'Update']]} onChange={(kind) => setFilter({ ...filter, kind })} />
        <Segmented compact label="Result" value={filter.status} options={[['all', 'All'], ['done', 'Done'], ['problem', 'With problems'], ['running', 'Running']]} onChange={(status) => setFilter({ ...filter, status })} />
        <button type="button" onClick={onImport} className={button} title="Add runs and mappings from a file">
          <Upload size={13} /> Import
        </button>
        <button type="button" disabled={chosen.length === 0} onClick={() => onExport(chosen.map((run) => run.id))} className={button} title="Save the selected runs to a file. It has no passwords, but names, conditions and rows that were refused.">
          <Download size={13} /> Export{chosen.length > 0 && ` ${chosen.length}`}
        </button>
        <button type="button" disabled={chosen.length === 0} onClick={() => void remove()} className={`${button} hover:text-red-400`}>
          <Trash2 size={13} /> Delete
        </button>
      </div>
      {error && <p className="shrink-0 border-b border-(--c-292d36) px-4 py-2 text-red-400">{error}</p>}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[860px] table-fixed text-left">
          <thead className="sticky top-0 z-10 bg-(--c-14171d) text-[11px] text-gray-500">
            <tr>
              <th className="w-10 py-2 pl-4">
                <input type="checkbox" aria-label="Select all listed runs" disabled={ended.length === 0} checked={ended.length > 0 && ended.every((run) => picked.has(run.id))} onChange={(event) => setPicked(new Set(event.target.checked ? ended.map((run) => run.id) : []))} />
              </th>
              <th className="font-medium">Migration</th>
              <th className="w-20 font-medium">Result</th>
              <th className="w-28 text-right font-medium">Rows</th>
              <th className="w-20 text-right font-medium">Rejected</th>
              <th className="w-24 text-right font-medium" title="Average over the whole run">Rows/s</th>
              <th className="w-28 text-right font-medium">Took</th>
              <th className="w-40 pl-6 font-medium">Started</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody className="text-gray-300">
            {shown.map((run) => {
              const speed = speedOf(run);
              return (
                <tr key={run.id} className="border-t border-(--c-252a33) align-top hover:bg-white/[0.03]">
                  <td className="py-2.5 pl-4">
                    <input type="checkbox" aria-label={`Select ${run.name}`} disabled={isGoing(run)} checked={picked.has(run.id)} onChange={(event) => pick(run.id, event.target.checked)} />
                  </td>
                  <td className="py-2 pr-4">
                    <button type="button" onClick={() => onOpen(run)} className="flex w-full items-start gap-2 text-left">
                      <KindIcon kind={run.kind} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-gray-100 hover:text-blue-300">{run.name}</span>
                        <span className="block truncate text-[11px] text-gray-500">
                          {run.sourceName} → {run.targetName}
                          {run.kind === 'insert' && ` · ${run.tables} table${run.tables === 1 ? '' : 's'}`}
                          {run.imported && ' · from a file'}
                        </span>
                        {run.problem && <span className="block truncate text-[11px] text-red-400" title={run.problem}>{run.problem}</span>}
                      </span>
                    </button>
                  </td>
                  <td className="py-2"><RunStatus status={run.status} /></td>
                  <td className="py-2 text-right tabular-nums">{countText(run.rows)}</td>
                  <td className={`py-2 text-right tabular-nums ${run.rejected ? 'text-amber-400' : 'text-gray-600'}`}>{countText(run.rejected)}</td>
                  <td className="py-2 text-right tabular-nums">{speed === null ? '–' : countText(speed)}</td>
                  <td className="py-2 text-right tabular-nums">{run.activeMs < 1000 ? '< 1 s' : durationText(run.activeMs)}</td>
                  <td className="py-2 pl-6 text-gray-400">{new Date(run.startedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="py-1.5">
                    <button type="button" title="Use again: a new migration with these settings" aria-label={`Use ${run.name} again`} onClick={() => void again(run)} className="rounded p-1 text-gray-500 hover:bg-white/5 hover:text-white">
                      <Undo2 size={13} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {runs && shown.length === 0 && <p className="p-8 text-center text-gray-500">{runs.length ? 'No run fits the filter.' : 'Nothing was run yet.'}</p>}
        {!runs && !error && <p className="p-8 text-center text-gray-500">Loading…</p>}
      </div>
      {shown.length > 0 && (
        <div className="shrink-0 border-t border-(--c-292d36) bg-(--c-14171d) px-4 py-2 tabular-nums text-gray-500">
          {countText(shown.length)} run{shown.length === 1 ? '' : 's'} · {countText(totals.rows)} rows · {durationText(totals.activeMs)}
          {totals.rejected > 0 && ` · ${countText(totals.rejected)} rejected`}
        </div>
      )}
    </div>
  );
}
