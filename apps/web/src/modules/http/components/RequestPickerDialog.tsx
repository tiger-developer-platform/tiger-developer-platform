import { useMemo, useState } from 'react';
import type { HttpCollectionsTree, HttpMethod } from '@tiger-developer-platform/contracts';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { ListChecks, Search } from '../../../core/icons';
import { createRequest } from '@tiger-developer-platform/http-engine/request';
import { runOrder } from '@tiger-developer-platform/http-engine/runner';
import { METHOD_COLORS, methodShort } from '../../../core/lib/methodStyle';

interface RequestPickerDialogProps {
  tree: HttpCollectionsTree;
  /** One request only (replacing a step's request). */
  single?: boolean;
  onPick: (nodeIds: string[]) => void;
  onClose: () => void;
}

interface Choice {
  id: string;
  name: string;
  method: HttpMethod;
  url: string;
  /** "Folder / Sub-folder" ('' at the top of the collection). */
  folder: string;
}

/** Picks saved requests (in collection order) to add as scenario steps. */
export default function RequestPickerDialog({ tree, single = false, onPick, onClose }: RequestPickerDialogProps) {
  const [search, setSearch] = useState('');
  /** Picked ids, in the order they were picked. */
  const [picked, setPicked] = useState<string[]>([]);

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return tree.collections
      .map((collection) => {
        const choices: Choice[] = runOrder(tree.nodes, collection.id, null).map((item) => ({
          id: item.node.id,
          name: item.node.name,
          method: item.request.method,
          url: createRequest(item.node.request).url,
          folder: item.folder,
        }));
        const shown = needle
          ? choices.filter((choice) => `${collection.name} ${choice.folder} ${choice.name} ${choice.method} ${choice.url}`.toLowerCase().includes(needle))
          : choices;
        return { collection, choices: shown };
      })
      .filter((group) => group.choices.length > 0);
  }, [tree, search]);

  const toggle = (id: string) => {
    if (single) {
      onPick([id]);
      return;
    }
    setPicked((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  return (
    <Modal
      title={single ? 'Choose a request' : 'Add requests'}
      subtitle={single ? 'The step sends this saved request.' : 'Each request becomes a step, in the order you pick them.'}
      icon={<ListChecks size={18} />}
      onClose={onClose}
      widthClass="max-w-[620px]"
      footer={
        single ? undefined : (
          <>
            <button type="button" onClick={onClose} className={secondaryButtonClass}>
              Cancel
            </button>
            <button type="button" disabled={picked.length === 0} onClick={() => onPick(picked)} className={primaryButtonClass}>
              {picked.length > 1 ? `Add ${picked.length} steps` : 'Add step'}
            </button>
          </>
        )
      }
    >
      <div className="mb-3 flex items-center gap-2 rounded-md border border-(--c-343a46) bg-(--c-111318) px-2.5 focus-within:border-blue-500">
        <Search size={13} className="shrink-0 text-(--c-626b7a)" />
        <input
          autoFocus
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by name, address or folder"
          aria-label="Search requests"
          className="h-8 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
        />
      </div>

      <div className="max-h-[min(420px,55vh)] overflow-y-auto rounded-md border border-(--c-2b303b)" role="listbox" aria-multiselectable={!single} aria-label="Saved requests">
        {groups.length === 0 && (
          <p className="px-4 py-8 text-center text-xs text-(--c-626b7a)">
            {tree.collections.length === 0 ? 'Save requests in a collection first.' : 'No request matches.'}
          </p>
        )}
        {groups.map(({ collection, choices }) => (
          <section key={collection.id}>
            <h3 className="sticky top-0 z-10 border-b border-(--c-252a33) bg-(--c-1a1e27) px-3 py-1.5 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-858d9b)">
              {collection.name}
            </h3>
            {choices.map((choice) => {
              const order = picked.indexOf(choice.id);
              return (
                <button
                  key={choice.id}
                  type="button"
                  role="option"
                  aria-selected={order >= 0}
                  onClick={() => toggle(choice.id)}
                  className={`flex w-full items-center gap-2.5 border-b border-(--c-1c2029) px-3 py-1.5 text-left last:border-b-0 ${
                    order >= 0 ? 'bg-blue-500/10' : 'hover:bg-(--c-1c2029)'
                  }`}
                >
                  {!single && (
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[9.5px] font-semibold ${
                        order >= 0 ? 'border-blue-500 bg-blue-500 text-[white]' : 'border-(--c-4b5563)'
                      }`}
                    >
                      {order >= 0 ? order + 1 : ''}
                    </span>
                  )}
                  <span className={`w-9 shrink-0 font-mono text-[10px] font-bold ${METHOD_COLORS[choice.method]}`}>{methodShort(choice.method)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs text-(--c-d5d8df)">{choice.name}</span>
                    <span className="block truncate font-mono text-[10.5px] text-(--c-626b7a)">
                      {choice.folder ? `${choice.folder} · ` : ''}
                      {choice.url || '(no URL)'}
                    </span>
                  </span>
                </button>
              );
            })}
          </section>
        ))}
      </div>
    </Modal>
  );
}
