import { useEffect, useState } from 'react';
import type { MigrationRunSummary } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../../core/api/client';
import Modal from '../../../../core/components/Modal';
import { History, Trash2 } from '../../../../core/icons';
import { confirmDialog } from '../../../../core/lib/dialogs';
import { migrationsApi } from '../../api/migrations';
import { countText, durationText } from '../../lib/migration';
import { RunStatus } from './RunStatus';

/** Migrations run before, newest first. */
export default function MigrationRuns({ onClose, onOpen }: { onClose: () => void; onOpen: (run: MigrationRunSummary) => void }) {
  const [runs, setRuns] = useState<MigrationRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    migrationsApi.runs().then(setRuns, (loadError: unknown) => setError(errorMessage(loadError, 'The runs could not be loaded.')));
  }, []);

  const remove = async (run: MigrationRunSummary) => {
    if (!(await confirmDialog({ message: `Delete the record of "${run.name}"?\n\nThe copied data stays in the target.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await migrationsApi.remove(run.id);
      setRuns((before) => before?.filter((item) => item.id !== run.id) ?? null);
    } catch (removeError) {
      setError(errorMessage(removeError, 'The run could not be deleted.'));
    }
  };

  return (
    <Modal title="Earlier Migrations" icon={<History size={16} />} onClose={onClose} widthClass="max-w-[720px]">
      <div className="min-h-0 overflow-y-auto p-2">
        {error && <p className="p-3 text-xs text-red-400">{error}</p>}
        {runs?.length === 0 && <p className="p-4 text-center text-xs text-gray-500">No migrations yet.</p>}
        {runs?.map((run) => (
          <div key={run.id} className="group flex items-center gap-2 rounded-md px-3 py-2 hover:bg-white/5">
            <button type="button" onClick={() => onOpen(run)} className="min-w-0 flex-1 text-left">
              <span className="flex items-center gap-2 text-xs text-gray-200">
                <span className="truncate">{run.name}</span>
                <RunStatus status={run.status} />
              </span>
              <span className="mt-0.5 block truncate text-[11px] text-gray-500">
                {run.sourceName} → {run.targetName} · {run.tables} table{run.tables === 1 ? '' : 's'} · {countText(run.rows)} rows · {durationText(run.activeMs)} · {new Date(run.startedAt).toLocaleString()}
              </span>
            </button>
            {run.finishedAt && (
              <button type="button" title="Delete the record" aria-label={`Delete ${run.name}`} onClick={() => void remove(run)} className="rounded p-1.5 text-gray-600 hover:bg-white/5 hover:text-red-400">
                <Trash2 size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}
