import type { NotesTree, NoteTrashItem } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { FileText, Folder, Notebook, Trash2, Undo2 } from '../../../core/icons';
import { alertDialog, confirmDialog } from '../../../core/lib/dialogs';
import { notesApi } from '../api';
import { pageTitle } from '../lib/tree';

const ICONS = { notebook: Notebook, section: Folder, page: FileText };
const nameOf = (item: NoteTrashItem) => (item.kind === 'page' ? pageTitle(item.name) : item.name);

/** Deleted pages, sections and notebooks, to restore or remove for good. */
export default function TrashList({ tree, onChanged }: { tree: NotesTree | null; onChanged: () => void }) {
  const [items, setItems] = useState<NoteTrashItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Loaded again with the tree: every change of the trash reloads it.
  useEffect(() => {
    let live = true;
    notesApi.trashItems().then(
      (loaded) => {
        if (!live) return;
        setItems(loaded);
        setError(null);
      },
      (failure: unknown) => live && setError(errorMessage(failure, 'The trash could not be loaded.')),
    );
    return () => {
      live = false;
    };
  }, [tree]);

  const change = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (failure) {
      void alertDialog(errorMessage(failure, 'The trash could not be changed.'));
    }
    onChanged();
  };
  const purge = async (item: NoteTrashItem) => {
    const inside = item.kind === 'page' ? ' and its subpages' : ' and everything in it';
    if (!(await confirmDialog({ message: `Delete "${nameOf(item)}"${inside} for good?\n\nThis cannot be undone.`, confirmLabel: 'Delete', danger: true }))) return;
    await change(() => notesApi.purge(item.kind, item.id));
  };
  const empty = async () => {
    if (!(await confirmDialog({ message: 'Delete everything in the trash for good?\n\nThis cannot be undone.', confirmLabel: 'Empty trash', danger: true }))) return;
    await change(() => notesApi.emptyTrash());
  };

  if (error) return <p className="px-4 py-6 text-center text-xs text-red-300">{error}</p>;
  if (!items) return null;
  if (!items.length) return <p className="px-4 py-6 text-center text-xs text-(--c-626b7a)">The trash is empty. Deleted notes stay here for 30 days.</p>;

  const button = 'shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-2b303b) hover:text-white';
  return (
    <>
      <div className="flex items-center justify-between px-3 pb-1.5 text-[10.5px] text-(--c-626b7a)">
        Removed after 30 days
        <button type="button" onClick={() => void empty()} className="hover:text-white hover:underline">
          Empty trash
        </button>
      </div>
      <ul aria-label="Trash">
        {items.map((item) => {
          const Icon = ICONS[item.kind];
          return (
            <li key={item.id} className="flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-(--c-202530)">
              <Icon size={13} className="shrink-0 text-(--c-737d8d)" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-(--c-d1d5db)">{nameOf(item)}</span>
                <span className="block truncate text-[10.5px] text-(--c-626b7a)">
                  {[item.location, new Date(item.deletedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })].filter(Boolean).join(' · ')}
                </span>
              </span>
              <button type="button" title="Restore" aria-label={`Restore ${nameOf(item)}`} onClick={() => void change(() => notesApi.restore(item.kind, item.id))} className={button}>
                <Undo2 size={13} />
              </button>
              <button type="button" title="Delete for good" aria-label={`Delete ${nameOf(item)} for good`} onClick={() => void purge(item)} className={button}>
                <Trash2 size={13} />
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
