import { useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { secondaryButtonClass } from '../../../core/components/Modal';
import { Key, Loader2, Trash2 } from '../../../core/icons';
import { formatCellValue } from '../lib/format';

/** Rows listed in the dialog; the others are only counted. */
const MAX_LISTED = 50;

interface DeleteRowsDialogProps {
  tableLabel: string;
  production: boolean;
  columns: string[];
  keyColumns: string[];
  rows: Record<string, unknown>[];
  /** Deletes the rows; what it throws is shown, and the dialog stays open. */
  onDelete: () => Promise<void>;
  onClose: () => void;
}

/** Shows the rows that will be deleted and asks for confirmation. */
export default function DeleteRowsDialog({ tableLabel, production, columns, keyColumns, rows: chosen, onDelete, onClose }: DeleteRowsDialogProps) {
  // As they were when the dialog opened: the result changes once they are deleted.
  const [rows] = useState(chosen);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const what = rows.length === 1 ? 'row' : `${rows.length.toLocaleString()} rows`;
  // The key tells which rows they are, so it comes first.
  const shown = [...keyColumns, ...columns.filter((column) => !keyColumns.includes(column))];

  const run = async () => {
    setDeleting(true);
    setError(null);
    try {
      await onDelete();
      onClose();
    } catch (deleteError) {
      setError(errorMessage(deleteError, 'The rows could not be deleted.'));
      setDeleting(false);
    }
  };

  return (
    <Modal
      title={`Delete ${what}?`}
      subtitle={`${tableLabel}${production ? ' · production' : ''}`}
      icon={<Trash2 size={16} />}
      onClose={deleting ? () => undefined : onClose}
      widthClass="max-w-[760px]"
      footer={
        <>
          <button type="button" autoFocus onClick={onClose} disabled={deleting} className={secondaryButtonClass}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void run()}
            disabled={deleting}
            className="flex items-center gap-2 rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-[white] hover:bg-red-500 disabled:opacity-50"
          >
            {deleting && <Loader2 size={13} className="animate-spin" />}
            Delete {what}
          </button>
        </>
      }
    >
      <div className="space-y-3 px-5 py-4 text-xs text-gray-300">
        <p className="text-gray-400">
          {rows.length === 1 ? 'This row is' : 'These rows are'} deleted from the database right away, in one transaction. It cannot be undone.
        </p>
        <div className="max-h-80 overflow-auto rounded border border-(--c-2b303b)">
          <table className="border-collapse text-left text-[11px]">
            <thead className="sticky top-0 bg-(--c-1b1f28) text-gray-400">
              <tr>
                {shown.map((column) => (
                  <th key={column} className="whitespace-nowrap border-b border-r border-(--c-303541) px-2 py-1.5 font-semibold">
                    {keyColumns.includes(column) && <Key size={10} className="mr-1 inline text-amber-400" aria-label="primary key" />}
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, MAX_LISTED).map((row, index) => (
                <tr key={index}>
                  {shown.map((column) => {
                    const value = row[column];
                    const empty = value === null || value === undefined;
                    const text = empty ? 'NULL' : formatCellValue(value);
                    return (
                      <td key={column} title={text} className={`max-w-60 truncate border-b border-r border-(--c-292d36) px-2 py-1 ${empty ? 'italic text-gray-600' : ''}`}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > MAX_LISTED && <p className="text-gray-500">…and {(rows.length - MAX_LISTED).toLocaleString()} more rows.</p>}
        {error && <p className="whitespace-pre-wrap text-red-400">{error}</p>}
      </div>
    </Modal>
  );
}
