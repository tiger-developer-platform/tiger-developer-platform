import { useState } from 'react';

import { Trash2 } from '../../../core/icons';
import { keyValue, type KeyValue } from '@tiger-developer-platform/http-engine/request';

interface KeyValueEditorProps {
  rows: KeyValue[];
  onChange: (rows: KeyValue[]) => void;
  namePlaceholder?: string;
  valuePlaceholder?: string;
  label: string;
}

const cellClass =
  'w-full min-w-0 bg-transparent px-2.5 py-1.5 font-mono text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563) focus:bg-(--c-171b24)';

/** Editable name/value table; typing in the last (empty) row adds a row. */
export default function KeyValueEditor({
  rows,
  onChange,
  namePlaceholder = 'Name',
  valuePlaceholder = 'Value',
  label,
}: KeyValueEditorProps) {
  const update = (id: string, patch: Partial<KeyValue>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  // The empty row at the end becomes a real row (same id, so the input keeps the focus) once something is typed in it.
  const [draft, setDraft] = useState(keyValue);
  const shown = [...rows, draft];
  const addFromDraft = (patch: Partial<KeyValue>) => {
    onChange([...rows, { ...draft, ...patch }]);
    setDraft(keyValue());
  };

  return (
    <table className="w-full table-fixed border-collapse text-xs" aria-label={label}>
      <thead>
        <tr className="text-left text-[10.5px] uppercase tracking-wide text-(--c-626b7a)">
          <th className="w-8" />
          <th className="px-2.5 py-1.5 font-semibold">{namePlaceholder}</th>
          <th className="px-2.5 py-1.5 font-semibold">{valuePlaceholder}</th>
          <th className="w-8" />
        </tr>
      </thead>
      <tbody>
        {shown.map((row) => {
          const isDraft = row === draft;
          return (
            <tr key={row.id} className="group border-t border-(--c-252a33)">
              <td className="text-center">
                {!isDraft && (
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(event) => update(row.id, { enabled: event.target.checked })}
                    aria-label={`Use ${row.name || 'row'}`}
                    className="accent-blue-500"
                  />
                )}
              </td>
              <td className="border-l border-(--c-252a33)">
                <input
                  value={row.name}
                  placeholder={namePlaceholder}
                  aria-label={namePlaceholder}
                  onChange={(event) =>
                    isDraft ? addFromDraft({ name: event.target.value }) : update(row.id, { name: event.target.value })
                  }
                  className={`${cellClass} ${row.enabled ? '' : 'opacity-50'}`}
                />
              </td>
              <td className="border-l border-(--c-252a33)">
                <input
                  value={row.value}
                  placeholder={valuePlaceholder}
                  aria-label={valuePlaceholder}
                  onChange={(event) =>
                    isDraft ? addFromDraft({ value: event.target.value }) : update(row.id, { value: event.target.value })
                  }
                  className={`${cellClass} ${row.enabled ? '' : 'opacity-50'}`}
                />
              </td>
              <td className="text-center">
                {!isDraft && (
                  <button
                    type="button"
                    onClick={() => onChange(rows.filter((item) => item.id !== row.id))}
                    title="Remove"
                    aria-label={`Remove ${row.name || 'row'}`}
                    className="rounded p-1 text-(--c-626b7a) opacity-0 hover:text-red-400 group-hover:opacity-100 focus:opacity-100"
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
