import { useRef, useState } from 'react';

import { AlertTriangle, Trash2, Upload } from '../../../core/icons';
import { pickedFiles } from '../lib/pickedFiles';
import { formatBytes, multipartRow, type MultipartRow } from '@tiger-developer-platform/http-engine/request';

interface MultipartEditorProps {
  rows: MultipartRow[];
  onChange: (rows: MultipartRow[]) => void;
}

const cellClass =
  'w-full min-w-0 bg-transparent px-2.5 py-1.5 font-mono text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563) focus:bg-(--c-171b24)';

/** multipart/form-data fields: text or files. Typing in the last (empty) row adds a field. */
export default function MultipartEditor({ rows, onChange }: MultipartEditorProps) {
  const [draft, setDraft] = useState(() => multipartRow());
  const fileInput = useRef<HTMLInputElement>(null);
  /** Row the file chooser is open for (a ref: the chooser's change event may come before a re-render). */
  const pickingFor = useRef<string | null>(null);
  const shown = [...rows, draft];

  const update = (row: MultipartRow, patch: Partial<MultipartRow>) => {
    if (row.id !== draft.id) {
      onChange(rows.map((item) => (item.id === row.id ? { ...item, ...patch } : item)));
      return;
    }
    onChange([...rows, { ...draft, ...patch }]);
    setDraft(multipartRow());
  };

  const choose = (row: MultipartRow) => {
    pickingFor.current = row.id;
    fileInput.current?.click();
  };

  const picked = (file: File | undefined) => {
    const row = shown.find((item) => item.id === pickingFor.current);
    pickingFor.current = null;
    if (!file || !row) return;
    const path = window.desktopAPI?.files?.pathFor(file) ?? null;
    if (!path) pickedFiles.set(row.id, file);
    update(row, {
      kind: 'file',
      name: row.name || file.name.replace(/\.[^.]+$/, ''),
      file: { fileName: file.name, size: file.size, contentType: file.type, path },
    });
  };

  return (
    <>
      <table className="w-full table-fixed border-collapse text-xs" aria-label="Multipart fields">
        <thead>
          <tr className="text-left text-[10.5px] uppercase tracking-wide text-(--c-626b7a)">
            <th className="w-8" />
            <th className="w-[30%] px-2.5 py-1.5 font-semibold">Field</th>
            <th className="w-[68px] px-1.5 py-1.5 font-semibold">Type</th>
            <th className="px-2.5 py-1.5 font-semibold">Value</th>
            <th className="w-8" />
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => {
            const isDraft = row.id === draft.id;
            const missing = row.kind === 'file' && row.file && !row.file.path && !pickedFiles.has(row.id);
            return (
              <tr key={row.id} className="group border-t border-(--c-252a33)">
                <td className="text-center">
                  {!isDraft && (
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(event) => update(row, { enabled: event.target.checked })}
                      aria-label={`Use ${row.name || 'field'}`}
                      className="accent-blue-500"
                    />
                  )}
                </td>
                <td className="border-l border-(--c-252a33)">
                  <input
                    value={row.name}
                    placeholder="Field"
                    aria-label="Field"
                    onChange={(event) => update(row, { name: event.target.value })}
                    className={`${cellClass} ${row.enabled ? '' : 'opacity-50'}`}
                  />
                </td>
                <td className="border-l border-(--c-252a33)">
                  <select
                    aria-label="Field type"
                    value={row.kind}
                    onChange={(event) => update(row, { kind: event.target.value === 'file' ? 'file' : 'text' })}
                    className="w-full cursor-pointer bg-transparent px-1.5 py-1.5 text-xs text-(--c-aab1bd) outline-none"
                  >
                    <option value="text" className="bg-(--c-171b24)">
                      Text
                    </option>
                    <option value="file" className="bg-(--c-171b24)">
                      File
                    </option>
                  </select>
                </td>
                <td className="border-l border-(--c-252a33)">
                  {row.kind === 'text' ? (
                    <input
                      value={row.value}
                      placeholder="Value"
                      aria-label="Value"
                      onChange={(event) => update(row, { value: event.target.value })}
                      className={`${cellClass} ${row.enabled ? '' : 'opacity-50'}`}
                    />
                  ) : (
                    <div className={`flex min-w-0 items-center gap-2 px-2 py-1 ${row.enabled ? '' : 'opacity-50'}`}>
                      <button
                        type="button"
                        onClick={() => choose(row)}
                        className="flex shrink-0 items-center gap-1 rounded border border-(--c-343a46) px-2 py-0.5 text-[11px] text-(--c-c4c9d2) hover:bg-(--c-252a34)"
                      >
                        <Upload size={11} />
                        {row.file ? 'Change…' : 'Choose file…'}
                      </button>
                      {row.file && (
                        <span className="min-w-0 truncate font-mono text-[11px] text-(--c-aab1bd)" title={row.file.path ?? row.file.fileName}>
                          {row.file.fileName}
                          {row.file.size > 0 && <span className="text-(--c-626b7a)"> · {formatBytes(row.file.size)}</span>}
                        </span>
                      )}
                      {missing && (
                        <span className="flex shrink-0 items-center gap-1 text-[11px] text-amber-300" title="Files chosen in the browser are not kept after a reload.">
                          <AlertTriangle size={11} />
                          choose again
                        </span>
                      )}
                    </div>
                  )}
                </td>
                <td className="text-center">
                  {!isDraft && (
                    <button
                      type="button"
                      onClick={() => {
                        pickedFiles.delete(row.id);
                        onChange(rows.filter((item) => item.id !== row.id));
                      }}
                      title="Remove"
                      aria-label={`Remove ${row.name || 'field'}`}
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
      <input
        ref={fileInput}
        type="file"
        className="hidden"
        onChange={(event) => {
          picked(event.target.files?.[0]);
          event.target.value = '';
        }}
      />
    </>
  );
}
