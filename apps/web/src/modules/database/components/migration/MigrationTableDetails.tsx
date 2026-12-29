import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { sql } from '@codemirror/lang-sql';
import type { DatabaseType, MigrationCheck, MigrationPreview, MigrationTable, MigrationTablePlan, MigrationTargetAction } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../../core/api/client';
import CodeEditor from '../../../../core/components/CodeEditor';
import { Segmented } from '../../../../core/components/settingsControls';
import SubTabs from '../../../../core/components/SubTabs';
import { AlertTriangle, Loader2, Plus, RefreshCw } from '../../../../core/icons';
import { migrationsApi } from '../../api/migrations';
import { countText, mappingProblem, originOf, type MappedPlan } from '../../lib/migration';
import type { SchemaRef } from '../../tabs';
import ColumnMapping from './ColumnMapping';

interface MigrationTableDetailsProps {
  source: SchemaRef;
  target: SchemaRef;
  sourceType: DatabaseType;
  targetType: DatabaseType;
  plan: MigrationTablePlan;
  /** The user's query, when this is not a table. */
  query: string | undefined;
  onChange: (plan: MigrationTablePlan) => void;
  onPlanAgain: (patch: { target?: string; query?: string; recreate?: boolean }) => void;
  /** Runs the CREATE TABLE now. */
  onCreate: () => void;
  creating: boolean;
  createError: string | undefined;
  /** The target connection is read-only. */
  readOnly: boolean;
}

/** One table of the migration: its rows, the columns and the CREATE TABLE. */
export default function MigrationTableDetails({ source, target, sourceType, targetType, plan, query, onChange, onPlanAgain, onCreate, creating, createError, readOnly }: MigrationTableDetailsProps) {
  const creates = !plan.exists || plan.table.action === 'recreate';
  // A missing table is created first, then mapped.
  const [view, setView] = useState<'rows' | 'columns' | 'ddl'>(plan.error && query !== undefined ? 'rows' : creates ? 'ddl' : 'columns');
  const [targetName, setTargetName] = useState(plan.table.target);
  const [queryText, setQueryText] = useState(query ?? '');
  const { table } = plan;
  const change = (patch: Partial<MigrationTable>) => onChange({ ...plan, table: { ...table, ...patch } });
  const filled = table.columns.filter((column) => originOf(column) !== 'none').length;
  const checked = useCheck(source, target, plan);
  const { lost = [] } = plan as MappedPlan;
  const notes = [...(lost.length ? [`From the earlier mapping, not possible here because a column is missing: ${lost.join(', ')}.`] : []), ...checked.warnings];

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-(--c-252a33) px-4 py-2.5 text-xs">
        <span className="font-semibold text-gray-100">{table.source ?? 'Query'}</span>
        <span className="text-gray-500">→</span>
        <input
          value={targetName}
          aria-label="Target table"
          onChange={(event) => setTargetName(event.target.value)}
          onBlur={() => {
            const next = targetName.trim();
            if (next && next !== table.target) onPlanAgain({ target: next });
            else setTargetName(table.target);
          }}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
          className="h-7 w-56 rounded-md border border-(--c-303541) bg-(--c-1c2029) px-2 text-gray-200 outline-none focus:border-blue-500"
        />
        {!plan.error &&
          (plan.exists ? (
            <Segmented<MigrationTargetAction>
              compact
              label="The target table exists"
              value={table.action}
              options={[['append', 'Add to it'], ['empty', 'Empty it first'], ['recreate', 'Drop and create']]}
              // Dropped and made anew, its columns are those of the source again.
              onChange={(action) => (action === 'recreate' || table.action === 'recreate' ? onPlanAgain({ recreate: action === 'recreate' }) : change({ action }))}
            />
          ) : (
            <span className="text-emerald-400">not in the target yet</span>
          ))}
        {!plan.error && (
          <span className="ml-auto text-gray-500" title={plan.method === 'ranges' ? 'Read in parts by its key, in parallel. After a stop it goes on where it was.' : 'It has no single-column number key: read in one go. After a stop it starts again.'}>
            {plan.method === 'ranges' ? 'parallel, resumable' : 'read in one go'}
          </span>
        )}
      </div>

      {plan.error && <p className="shrink-0 border-b border-(--c-252a33) px-4 py-2 text-xs text-red-400">{plan.error}</p>}
      {checked.problem && <p className="shrink-0 border-b border-(--c-252a33) px-4 py-2 text-xs text-red-400">{checked.problem}</p>}
      {notes.length > 0 && <Warnings items={notes} />}

      <SubTabs
        label="Table settings"
        value={view}
        onChange={setView}
        items={[
          ...(creates ? [{ id: 'ddl' as const, label: 'Create Table', disabled: Boolean(plan.error) }] : []),
          { id: 'columns', label: creates ? 'Columns' : 'Mapping', badge: plan.error ? null : `${filled}/${table.columns.length}`, disabled: Boolean(plan.error) },
          { id: 'rows', label: query === undefined ? 'Condition & Preview' : 'Query & Preview' },
          ...(!creates && table.after.length ? [{ id: 'ddl' as const, label: 'Indexes' }] : []),
        ]}
      />

      {view === 'columns' && !plan.error && <ColumnMapping plan={plan} creates={creates} sourceType={sourceType} onChange={(columns) => change({ columns })} />}
      {(view === 'rows' || plan.error) && (
        <Rows source={source} target={target} plan={plan} isQuery={query !== undefined} queryText={queryText} onQueryText={setQueryText} onReadQuery={() => onPlanAgain({ query: queryText })} onWhere={(where) => change({ where })} />
      )}
      {view === 'ddl' && !plan.error && (creates ? (
        <Ddl target={target} table={table} targetType={targetType} onChange={change}>
          {!plan.exists && (
            <>
              <button type="button" disabled={creating || readOnly || Boolean(mappingProblem(table))} onClick={onCreate} className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-emerald-600 px-3 text-xs font-medium text-[white] hover:bg-emerald-500 disabled:opacity-50">
                {creating ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />} Create table
              </button>
              <span className={createError ? 'text-red-400' : ''}>{createError ?? 'Then map its columns. Left as it is, the table is created when the migration starts.'}</span>
            </>
          )}
        </Ddl>
      ) : (
        <Statements table={table} onChange={change} />
      ))}
    </>
  );
}

function Warnings({ items }: { items: string[] }) {
  const [open, setOpen] = useState(items.length <= 3);
  return (
    <div className="shrink-0 border-b border-(--c-252a33) px-4 py-2 text-[11px] leading-5 text-amber-400/90">
      <button type="button" onClick={() => setOpen(!open)} className="flex items-center gap-1.5">
        <AlertTriangle size={12} /> {items.length} thing{items.length === 1 ? '' : 's'} to check{open ? '' : '…'}
      </button>
      {open && (
        <ul className="max-h-28 overflow-y-auto pl-5">
          {items.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Rows({
  source,
  target,
  plan,
  isQuery,
  queryText,
  onQueryText,
  onReadQuery,
  onWhere,
}: {
  source: SchemaRef;
  target: SchemaRef;
  plan: MigrationTablePlan;
  isQuery: boolean;
  queryText: string;
  onQueryText: (text: string) => void;
  onReadQuery: () => void;
  onWhere: (where: string) => void;
}) {
  const [preview, setPreview] = useState<{ data: MigrationPreview | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: false });
  const extensions = useMemo(() => sql({ schema: { T: plan.sourceColumns.map((column) => column.name) }, defaultTable: 'T' }), [plan.sourceColumns]);
  const changedQuery = isQuery && queryText !== (plan.table.query ?? '');

  const load = async (count: boolean) => {
    if (plan.error) return;
    setPreview((before) => ({ ...before, loading: true, error: null }));
    try {
      const data = await migrationsApi.preview(source, target, plan.table, count);
      setPreview({ data, error: null, loading: false });
    } catch (error) {
      setPreview({ data: null, error: errorMessage(error, 'The rows could not be read.'), loading: false });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isQuery && (
        <>
          <div className="h-36 shrink-0 border-b border-(--c-252a33)">
            <CodeEditor value={queryText} onChange={onQueryText} onRun={onReadQuery} extensions={extensions} ariaLabel="Query" />
          </div>
          {(changedQuery || plan.error) && (
            <div className="shrink-0 border-b border-(--c-252a33) px-4 py-2">
              <button type="button" onClick={onReadQuery} className="rounded-md bg-blue-600 px-3 py-1 text-xs text-[white] hover:bg-blue-500">Read columns</button>
            </div>
          )}
        </>
      )}
      {!plan.error && (
        <>
          <div className="flex shrink-0 items-center gap-2 px-4 pt-2 text-[10px] font-semibold tracking-wider text-gray-500">
            WHERE <span className="font-normal normal-case tracking-normal">condition in the SQL of the source; empty: all rows. The table is T.</span>
          </div>
          <div className="h-20 shrink-0 border-b border-(--c-252a33)">
            <CodeEditor value={plan.table.where} onChange={onWhere} onRun={() => void load(true)} extensions={extensions} placeholder="ORDER_DATE >= 20240101 AND STATUS <> 'X'" ariaLabel="Condition" />
          </div>
          <div className="flex shrink-0 items-center gap-3 px-4 py-2 text-xs">
            <button type="button" onClick={() => void load(false)} disabled={preview.loading} className="flex items-center gap-1.5 rounded-md border border-(--c-303541) px-3 py-1 text-gray-200 hover:bg-white/5 disabled:opacity-50">
              {preview.loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Preview
            </button>
            <button type="button" onClick={() => void load(true)} disabled={preview.loading} className="text-blue-400 hover:text-blue-300 disabled:opacity-50" title="Counting reads the whole table when no index helps">
              Preview and count
            </button>
            {preview.data?.count != null && <span className="text-gray-300">{countText(preview.data.count)} rows match</span>}
            {preview.error && <span className="min-w-0 flex-1 truncate text-red-400" title={preview.error}>{preview.error}</span>}
          </div>
          {preview.data && (
            <div className="min-h-0 flex-1 overflow-auto border-t border-(--c-252a33)">
              <table className="text-xs">
                <thead className="sticky top-0 bg-(--c-14171d)">
                  <tr>
                    {preview.data.columns.map((name, index) => (
                      <th key={name} className="whitespace-nowrap border-r border-(--c-252a33) px-2 py-1.5 text-left font-medium text-gray-400">
                        {name}
                        {preview.data!.inputs[index].length > 0 && <span className="ml-1 font-normal text-gray-600">from {preview.data!.inputs[index].join(', ')}</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="font-mono">
                  {preview.data.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-t border-(--c-252a33)">
                      {row.map((value, index) => (
                        <td key={index} className="max-w-72 truncate border-r border-(--c-252a33) px-2 py-1 text-gray-300">
                          {preview.data!.inputs[index].length > 0 && <span className="text-gray-500" title={preview.data!.inputs[index].join(', ')}>{preview.data!.before[rowIndex][index].map((before) => before ?? 'NULL').join(', ')} → </span>}
                          {value ?? <span className="text-gray-600">NULL</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.data.rows.length === 0 && <p className="p-4 text-xs text-gray-500">No rows match.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Ddl({ target, table, targetType, onChange, children }: { target: SchemaRef; table: MigrationTable; targetType: DatabaseType; onChange: (patch: Partial<MigrationTable>) => void; children: ReactNode }) {
  const [made, setMade] = useState<{ ddl: string; error: string | null } | null>(null);
  const extensions = useMemo(() => sql(), []);
  const columnsId = JSON.stringify([table.target, table.columns]);
  const latest = useRef(table);
  useEffect(() => {
    latest.current = table;
  });
  useEffect(() => {
    let cancelled = false;
    migrationsApi.ddl(target, latest.current).then(
      ({ ddl }) => !cancelled && setMade({ ddl, error: null }),
      (error: unknown) => !cancelled && setMade({ ddl: '', error: errorMessage(error, 'The statement could not be made.') }),
    );
    return () => {
      cancelled = true;
    };
  }, [columnsId, target]);

  if (!made) return <p className="p-4 text-xs text-gray-500">Loading…</p>;
  const edited = table.ddl !== null && table.ddl !== made.ddl;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-4 pt-2 text-[11px] text-gray-500 empty:hidden">{children}</div>
      <div className="flex shrink-0 items-center gap-3 px-4 py-2 text-[11px] text-gray-500">
        {made.error ? (
          <span className="text-red-400">{made.error}</span>
        ) : edited ? (
          <>
            <span className="text-amber-400">Edited: changes on the Columns page no longer change it.</span>
            <button type="button" onClick={() => onChange({ ddl: null })} className="text-blue-400 hover:text-blue-300">Make it from the columns again</button>
          </>
        ) : (
          `Made for ${targetType} from the columns. You can edit it, for example to add a tablespace or partitions.`
        )}
      </div>
      <div className="min-h-0 flex-[3] border-y border-(--c-252a33)">
        <CodeEditor value={table.ddl ?? made.ddl} onChange={(ddl) => onChange({ ddl: ddl === made.ddl ? null : ddl })} extensions={extensions} ariaLabel="CREATE TABLE" />
      </div>
      <div className="flex min-h-0 flex-[2] flex-col">
        <Statements table={table} onChange={onChange} />
      </div>
    </div>
  );
}

/** Indexes of a table that is created for the migration. */
function Statements({ table, onChange }: { table: MigrationTable; onChange: (patch: Partial<MigrationTable>) => void }) {
  const extensions = useMemo(() => sql(), []);
  return (
    <>
      <div className="px-4 py-2 text-[11px] text-gray-500">Run once the rows are in, because an index slows down loading. Separate statements with an empty line. Foreign keys are not created.</div>
      <div className="min-h-0 flex-1 border-t border-(--c-252a33)">
        <After value={table.after} onChange={(after) => onChange({ after })} extensions={extensions} />
      </div>
    </>
  );
}

/** Notes on the mapping as it is now; asked for a moment after the last change. */
function useCheck(source: SchemaRef, target: SchemaRef, plan: MigrationTablePlan): MigrationCheck {
  const [result, setResult] = useState<{ id: string } & MigrationCheck>({ id: '', warnings: plan.warnings, problem: null });
  const { table } = plan;
  const complete = !plan.error && mappingProblem(table) === null;
  const id = JSON.stringify([table.columns, table.where]);
  const latest = useRef(table);
  useEffect(() => {
    latest.current = table;
  });
  useEffect(() => {
    if (!complete) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      migrationsApi.check(source, target, latest.current).then(
        (check) => !cancelled && setResult({ id, ...check }),
        // Starting the migration says what is wrong.
        () => undefined,
      );
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, complete, source, target]);
  return result.id === id || result.id === '' ? result : { warnings: result.warnings, problem: null };
}

function After({ value, onChange, extensions }: { value: string[]; onChange: (statements: string[]) => void; extensions: ReturnType<typeof sql> }) {
  // The text as typed: empty lines being written would be lost otherwise.
  const [text, setText] = useState(value.join('\n\n'));
  return (
    <CodeEditor
      value={text}
      onChange={(next) => {
        setText(next);
        onChange(next.split(/\n\s*\n/).filter((statement) => statement.trim()));
      }}
      extensions={extensions}
      placeholder="CREATE INDEX …"
      ariaLabel="Statements after the rows"
    />
  );
}
