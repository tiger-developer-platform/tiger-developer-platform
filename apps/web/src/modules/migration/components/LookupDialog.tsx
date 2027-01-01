import { useEffect, useState, type ReactNode } from 'react';
import type { DatabaseColumn, MigrationLookup } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import { databasesApi, type SchemaRef } from '../../../core/api/databases';
import Modal from '../../../core/components/Modal';
import { Search } from '../../../core/icons';
import { lookupProblem, lookupText } from '../lib/migration';

const field = 'h-8 w-full min-w-0 rounded-md border border-(--c-303541) bg-(--c-14171d) px-2 text-xs text-gray-200 outline-none focus:border-blue-500 disabled:opacity-50';

interface LookupDialogProps {
  /** Table and column that are filled. */
  table: string;
  column: string;
  target: SchemaRef;
  lookup: MigrationLookup | null;
  sourceColumns: Array<{ name: string; dataType: string }>;
  onSave: (lookup: MigrationLookup) => void;
  onClose: () => void;
}

/** Takes a column's value from a row of another target table, such as the new ID of the parent row. */
export default function LookupDialog({ table, column, target, lookup, sourceColumns, onSave, onClose }: LookupDialogProps) {
  const [draft, setDraft] = useState<MigrationLookup>(lookup ?? { table: '', match: '', value: '', column: '', columnType: '', missing: 'reject' });
  const [tables, setTables] = useState<string[] | null>(null);
  const [columns, setColumns] = useState<{ table: string; items: DatabaseColumn[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { connectionId, schema } = target;
  const known = tables?.includes(draft.table) ?? false;
  const items = columns?.table === draft.table ? columns.items : null;
  const problem = lookupProblem(draft) ?? (tables && !known ? `${draft.table} is not a table of ${schema}.` : null);

  useEffect(() => {
    let cancelled = false;
    databasesApi.tables(connectionId, schema).then(
      ({ tables: found }) => !cancelled && setTables(found.map((item) => item.name).filter((name) => name !== table)),
      (loadError: unknown) => !cancelled && setError(errorMessage(loadError, 'The tables of the target could not be loaded.')),
    );
    return () => {
      cancelled = true;
    };
  }, [connectionId, schema, table]);

  useEffect(() => {
    if (!known) return;
    let cancelled = false;
    databasesApi.columns(connectionId, schema, draft.table).then(
      ({ columns: found }) => {
        if (cancelled) return;
        setError(null);
        setColumns({ table: draft.table, items: found });
        const keys = found.filter((item) => item.isPrimaryKey);
        // Usually the key is what is wanted.
        setDraft((before) => (before.table === draft.table && !before.value && keys.length === 1 ? { ...before, value: keys[0].name } : before));
      },
      (loadError: unknown) => !cancelled && setError(errorMessage(loadError, 'The columns of the table could not be loaded.')),
    );
    return () => {
      cancelled = true;
    };
  }, [connectionId, schema, draft.table, known]);

  const targetColumn = (name: 'match' | 'value', label: string) => (
    <select value={draft[name]} aria-label={label} disabled={!items} onChange={(event) => setDraft({ ...draft, [name]: event.target.value })} className={field}>
      {!items?.some((item) => item.name === draft[name]) && <option value={draft[name]}>{draft[name] ? `${draft[name]}${items ? ' (missing)' : ''}` : 'Column…'}</option>}
      {items?.map((item) => (
        <option key={item.name} value={item.name}>{item.name} · {item.dataType}</option>
      ))}
    </select>
  );

  return (
    <Modal
      title={`Value of ${column}`}
      subtitle="Found in another table of the target, such as the new ID of the parent row"
      icon={<Search size={16} />}
      onClose={onClose}
      widthClass="max-w-[600px]"
      footer={
        <>
          <span className="mr-auto self-center text-[11px] text-amber-400">{problem}</span>
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-gray-300 hover:bg-white/5">Cancel</button>
          <button type="button" disabled={problem !== null} onClick={() => onSave(draft)} className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">Use lookup</button>
        </>
      }
    >
      <div className="min-h-0 space-y-3 overflow-y-auto p-5 text-xs">
        {error && <p className="text-red-400">{error}</p>}
        <Line label="Look in table">
          <input value={draft.table} autoFocus={!lookup} list="lookup-tables" aria-label="Table of the lookup" placeholder={tables ? 'Type or choose a table' : 'Loading…'} onChange={(event) => setDraft({ ...draft, table: event.target.value, match: '', value: '' })} className={field} />
          <datalist id="lookup-tables">
            {tables?.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Line>
        <Line label="for the row where">{targetColumn('match', 'Column to compare')}</Line>
        <Line label="is the source's">
          <select value={draft.column} aria-label="Source column" onChange={(event) => setDraft({ ...draft, column: event.target.value, columnType: sourceColumns.find((item) => item.name === event.target.value)?.dataType ?? '' })} className={field}>
            {!sourceColumns.some((item) => item.name === draft.column) && <option value={draft.column}>{draft.column ? `${draft.column} (missing)` : 'Column…'}</option>}
            {sourceColumns.map((item) => (
              <option key={item.name} value={item.name}>{item.name} · {item.dataType}</option>
            ))}
          </select>
        </Line>
        <Line label="and take its">{targetColumn('value', 'Column to take')}</Line>
        <Line label="If none is found">
          <select value={draft.missing} aria-label="When no row is found" onChange={(event) => setDraft({ ...draft, missing: event.target.value as MigrationLookup['missing'] })} className={field}>
            <option value="reject">Reject the row</option>
            <option value="null">Leave the column NULL</option>
          </select>
        </Line>
        <p className="text-[11px] text-gray-500">{lookupProblem(draft) ? 'A row without a value in the source column gets NULL.' : `${column} = ${lookupText(draft)}. A row without a value in ${draft.column} gets NULL.`}</p>
      </div>
    </Modal>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-28 shrink-0 text-right text-gray-500">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
