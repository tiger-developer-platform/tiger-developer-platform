import { useState } from 'react';
import type { HttpEnvironment, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import Modal, { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Download, Plus, Settings2, Trash2 } from '../../../core/icons';
import type { Environments } from '../hooks/useEnvironments';
import { filledVariables } from '@tiger-developer-platform/http-engine/request';
import VariablesTable from './VariablesTable';
import { confirmDialog } from '../../../core/lib/dialogs';

interface EnvironmentsDialogProps {
  environments: Environments;
  onClose: () => void;
  /** Exports the saved environment (the dialog closes). */
  onExport: (environment: HttpEnvironment) => void;
}

interface Draft {
  /** null: not saved yet. */
  id: string | null;
  name: string;
  variables: HttpEnvironmentVariable[];
}

const toDraft = (environment: HttpEnvironment): Draft => ({
  id: environment.id,
  name: environment.name,
  variables: environment.variables.map((variable) => ({ ...variable })),
});

/** Creates and edits environments: named sets of {{variables}}, secrets in the OS credential store. */
export default function EnvironmentsDialog({ environments, onClose, onExport }: EnvironmentsDialogProps) {
  const first = environments.active ?? environments.environments[0] ?? null;
  const [draft, setDraft] = useState<Draft>(() =>
    first ? toDraft(first) : { id: null, name: 'Development', variables: [] },
  );
  const [saved, setSaved] = useState(() => JSON.stringify(draft));
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(draft) !== saved;

  const select = async (next: Draft) => {
    if (dirty && !(await confirmDialog({ message: 'Discard the changes to this environment?', confirmLabel: 'Discard', danger: true }))) return;
    setDraft(next);
    setSaved(JSON.stringify(next));
  };


  const save = async () => {
    setBusy(true);
    const result = await environments.save(draft.id, {
      name: draft.name.trim() || 'Untitled',
      variables: filledVariables(draft.variables),
    });
    setBusy(false);
    if (!result) return;
    const next = toDraft(result);
    setDraft(next);
    setSaved(JSON.stringify(next));
    if (!environments.active) environments.setActiveId(result.id);
  };


  return (
    <Modal
      title="Environments"
      subtitle="Use {{name}} in URLs, headers, bodies and auth"
      icon={<Settings2 size={18} />}
      onClose={() => {
        if (!dirty) onClose();
        else void confirmDialog({ message: 'Close without saving the changes?', confirmLabel: "Don't save", danger: true }).then((ok) => ok && onClose());
      }}
      widthClass="max-w-[860px]"
      footer={
        <>
          {draft.id && (
            <button
              type="button"
              onClick={async () => {
                if (!draft.id || !(await confirmDialog({ message: `Delete the environment "${draft.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
                await environments.remove(draft.id);
                const rest = environments.environments.filter((item) => item.id !== draft.id);
                const next = rest[0] ? toDraft(rest[0]) : { id: null, name: 'Development', variables: [] };
                setDraft(next);
                setSaved(JSON.stringify(next));
              }}
              className="mr-auto flex items-center gap-1.5 text-xs text-(--c-858d9b) hover:text-red-400"
            >
              <Trash2 size={13} />
              Delete environment
            </button>
          )}
          {draft.id && (
            <button
              type="button"
              onClick={async () => {
                const environment = environments.environments.find((item) => item.id === draft.id);
                if (!environment) return;
                if (dirty && !(await confirmDialog({ message: 'Export the saved version?\n\nUnsaved changes are not included.', confirmLabel: 'Export' }))) return;
                onExport(environment);
              }}
              className={`${secondaryButtonClass} flex items-center gap-1.5`}
            >
              <Download size={14} />
              Export…
            </button>
          )}
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            Close
          </button>
          <button type="button" disabled={busy || (!dirty && draft.id !== null)} onClick={() => void save()} className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      <div className="flex h-[min(480px,62vh)]">
        <nav aria-label="Environments" className="w-48 shrink-0 space-y-0.5 overflow-auto border-r border-(--c-2b303b) bg-(--c-171b24) p-2">
          {environments.environments.map((environment) => (
            <button
              key={environment.id}
              type="button"
              aria-current={draft.id === environment.id ? 'page' : undefined}
              onClick={() => select(toDraft(environment))}
              className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${
                draft.id === environment.id ? 'bg-blue-500/10 text-blue-400' : 'text-(--c-aab1bd) hover:bg-(--c-252b36) hover:text-white'
              }`}
            >
              <span className="min-w-0 flex-1 truncate">{environment.name}</span>
              {environments.activeId === environment.id && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" title="In use" />
              )}
            </button>
          ))}
          {draft.id === null && (
            <div className="rounded-md bg-blue-500/10 px-3 py-2 text-sm text-blue-400">{draft.name || 'New environment'}</div>
          )}
          <button
            type="button"
            onClick={() => select({ id: null, name: 'New Environment', variables: [] })}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs text-(--c-858d9b) hover:bg-(--c-252b36) hover:text-white"
          >
            <Plus size={13} />
            New environment
          </button>
        </nav>

        <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-auto p-5">
          <div className="max-w-[320px]">
            <label className={labelClass} htmlFor="environment-name">
              Name
            </label>
            <input
              id="environment-name"
              value={draft.name}
              maxLength={200}
              onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
              className={inputClass}
            />
          </div>

          <VariablesTable
            key={draft.id ?? 'new'}
            variables={draft.variables}
            onChange={(variables) => setDraft((current) => ({ ...current, variables }))}
          />
        </div>
      </div>
    </Modal>
  );
}
