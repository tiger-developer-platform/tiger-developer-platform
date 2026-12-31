import { useEffect, useState } from 'react';
import type { MigrationDefinition, MigrationKind, MigrationMapping, MigrationMappingDetail } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import Modal, { inputClass } from '../../../core/components/Modal';
import { Bookmark, Trash2 } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { migrationsApi } from '../api';

/** Mappings kept under a name: save the one on the screen, or use one. */
export default function MigrationMappings({ kind, definition, onClose, onUse, onSaved }: { kind: MigrationKind; onSaved: () => void; /** What is on the screen; null while it cannot be kept. */ definition: MigrationDefinition | null; onClose: () => void; onUse: (mapping: MigrationMappingDetail) => void }) {
  const [mappings, setMappings] = useState<MigrationMapping[] | null>(null);
  const [name, setName] = useState(definition?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    migrationsApi.mappings().then(setMappings, (loadError: unknown) => setError(errorMessage(loadError, 'The mappings could not be loaded.')));
  }, []);

  const attempt = async (work: () => Promise<void>, message: string) => {
    setError(null);
    try {
      await work();
    } catch (workError) {
      setError(errorMessage(workError, message));
    }
  };
  const save = async () => {
    if (!definition) return;
    const same = mappings?.find((mapping) => mapping.name.toLowerCase() === name.trim().toLowerCase());
    if (same && !(await confirmDialog({ message: `Replace the mapping "${same.name}"?`, confirmLabel: 'Replace' }))) return;
    await attempt(async () => {
      const made = await migrationsApi.saveMapping({ ...definition, name });
      setMappings(await migrationsApi.mappings());
      setSaved(made.name);
      onSaved();
    }, 'The mapping could not be saved.');
  };
  const remove = async (mapping: MigrationMapping) => {
    if (!(await confirmDialog({ message: `Delete the mapping "${mapping.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    await attempt(async () => {
      await migrationsApi.removeMapping(mapping.id);
      setMappings((before) => before?.filter((item) => item.id !== mapping.id) ?? null);
      onSaved();
    }, 'The mapping could not be deleted.');
  };

  // The name is unique among all mappings, but only those of this kind can be used here.
  const shown = mappings?.filter((mapping) => mapping.kind === kind);

  return (
    <Modal title="Saved Mappings" subtitle="Used with the connections chosen on the screen, or with their own when none are" icon={<Bookmark size={16} />} onClose={onClose} widthClass="max-w-[620px]">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        className="flex items-center gap-2 border-b border-(--c-2b303b) px-5 py-3"
      >
        <input value={name} maxLength={200} disabled={!definition} onChange={(event) => { setName(event.target.value); setSaved(null); }} aria-label="Name of the mapping" placeholder={definition ? 'Name, to keep the mapping on the screen' : 'Complete the migration to save it'} className={inputClass} />
        <button type="submit" disabled={!definition || !name.trim()} className="shrink-0 rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">Save</button>
      </form>
      <div className="min-h-0 overflow-y-auto p-2">
        {saved && <p className="px-3 py-1 text-xs text-emerald-400">Saved as "{saved}".</p>}
        {error && <p className="p-3 text-xs text-red-400">{error}</p>}
        {shown?.length === 0 && <p className="p-4 text-center text-xs text-gray-500">No saved mappings yet.</p>}
        {shown?.map((mapping) => (
          <div key={mapping.id} className="flex items-center gap-2 rounded-md px-3 py-2 hover:bg-white/5">
            <button type="button" title="Use this mapping" onClick={() => void attempt(async () => onUse(await migrationsApi.mapping(mapping.id)), 'The mapping could not be loaded.')} className="min-w-0 flex-1 text-left">
              <span className="block truncate text-xs text-gray-200">{mapping.name}</span>
              <span className="mt-0.5 block truncate text-[11px] text-gray-500">
                {mapping.sourceType} → {mapping.targetType}{kind === 'insert' && ` · ${mapping.tables} table${mapping.tables === 1 ? '' : 's'}`} · {new Date(mapping.updatedAt).toLocaleString()}
              </span>
            </button>
            <button type="button" title="Delete the mapping" aria-label={`Delete ${mapping.name}`} onClick={() => void remove(mapping)} className="rounded p-1.5 text-gray-600 hover:bg-white/5 hover:text-red-400">
              <Trash2 size={13} />
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}
