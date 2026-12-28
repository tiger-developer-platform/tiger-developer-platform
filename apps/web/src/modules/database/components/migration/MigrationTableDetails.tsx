import { useEffect, useMemo, useRef, useState } from 'react';
import { sql } from '@codemirror/lang-sql';
import type { DatabaseType, MigrationColumn, MigrationPreview, MigrationTable, MigrationTablePlan, MigrationTargetAction } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../../core/api/client';
import CodeEditor from '../../../../core/components/CodeEditor';
import ContextMenu from '../../../../core/components/ContextMenu';
import { Segmented } from '../../../../core/components/settingsControls';
import SubTabs from '../../../../core/components/SubTabs';
import { AlertTriangle, Key, Loader2, Plus, RefreshCw, Sparkles, Trash2 } from '../../../../core/icons';
import { migrationsApi } from '../../api/migrations';
import { countText, expressionPresets } from '../../lib/migration';
import type { SchemaRef } from '../../tabs';

interface MigrationTableDetailsProps {
  source: SchemaRef;
  target: SchemaRef;
  sourceType: DatabaseType;
  targetType: DatabaseType;
  plan: MigrationTablePlan;
  /** The user's query, when this is not a table. */
  query: string | undefined;
  onChange: (plan: MigrationTablePlan) => void;
  onPlanAgain: (patch: { target?: string; query?: string }) => void;
}

const cell = 'h-7 w-full rounded border border-transparent bg-transparent px-1.5 text-xs text-gray-200 outline-none hover:border-(--c-303541) focus:border-blue-500 disabled:opacity-60';

const quoteFor = (type: DatabaseType) => (name: string) =>
  type === 'mysql' || type === 'mariadb' || type === 'clickhouse' ? `\`${name.replace(/`/g, '``')}\`` : type === 'mssql' ? `[${name.replace(/\]/g, ']]')}]` : `"${name.replace(/"/g, '""')}"`;

/** One table of the migration: its rows, the columns and the CREATE TABLE. */
export default function MigrationTableDetails({ source, target, sourceType, targetType, plan, query, onChange, onPlanAgain }: MigrationTableDetailsProps) {
  const [view, setView] = useState<'rows' | 'columns' | 'ddl'>(query === undefined ? 'columns' : 'rows');
  const [targetName, setTargetName] = useState(plan.table.target);
  const [queryText, setQueryText] = useState(query ?? '');
  const { table } = plan;
  const creates = !plan.exists || table.action === 'recreate';
  const change = (patch: Partial<MigrationTable>) => onChange({ ...plan, table: { ...table, ...patch } });
  const included = table.columns.filter((column) => column.include).length;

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
              onChange={(action) => change({ action, ddl: null })}
            />
          ) : (
            <span className="text-emerald-400">will be created</span>
          ))}
        {!plan.error && (
          <span className="ml-auto text-gray-500" title={plan.method === 'ranges' ? 'Read in parts by its key, in parallel. After a stop it goes on where it was.' : 'It has no single-column number key: read in one go. After a stop it starts again.'}>
            {plan.method === 'ranges' ? 'parallel, resumable' : 'read in one go'}
          </span>
        )}
      </div>

      {plan.error && <p className="shrink-0 border-b border-(--c-252a33) px-4 py-2 text-xs text-red-400">{plan.error}</p>}
      {plan.warnings.length > 0 && <Warnings items={plan.warnings} />}

      <SubTabs
        label="Table settings"
        value={view}
        onChange={setView}
        items={[
          { id: 'columns', label: 'Columns', badge: plan.error ? null : `${included}/${table.columns.length}`, disabled: Boolean(plan.error) },
          { id: 'rows', label: query === undefined ? 'Condition & Preview' : 'Query & Preview' },
          { id: 'ddl', label: 'Create Table', disabled: Boolean(plan.error) || !creates },
        ]}
      />

      {view === 'columns' && !plan.error && <Columns plan={plan} creates={creates} sourceType={sourceType} onChange={(columns) => change({ columns })} />}
      {(view === 'rows' || plan.error) && (
        <Rows source={source} plan={plan} isQuery={query !== undefined} queryText={queryText} onQueryText={setQueryText} onReadQuery={() => onPlanAgain({ query: queryText })} onWhere={(where) => change({ where })} />
      )}
      {view === 'ddl' && !plan.error && (creates ? <Ddl target={target} table={table} targetType={targetType} onChange={change} /> : <p className="p-4 text-xs text-gray-500">The table exists and is used as it is.</p>)}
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

function Columns({ plan, creates, sourceType, onChange }: { plan: MigrationTablePlan; creates: boolean; sourceType: DatabaseType; onChange: (columns: MigrationColumn[]) => void }) {
  const { columns } = plan.table;
  const [menu, setMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  const quote = quoteFor(sourceType);
  const set = (index: number, patch: Partial<MigrationColumn>) => onChange(columns.map((column, position) => (position === index ? { ...column, ...patch } : column)));
  const targetTypes = new Map(plan.targetColumns.map((column) => [column.name, column]));

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={expressionPresets(sourceType, columns[menu.index], `T.${quote(columns[menu.index].source ?? '')}`).map(({ label, expression }) => ({ label, onSelect: () => set(menu.index, { expression }) }))}
        />
      )}
      <table className="w-full min-w-[600px] table-fixed text-xs">
        <thead className="sticky top-0 z-10 bg-(--c-14171d)">
          <tr className="text-left text-[10px] font-medium text-gray-500">
            <th className="w-9 py-2 pl-4" />
            <th className="w-[22%] py-2">Source</th>
            <th className="w-[20%] py-2" title="SQL of the source database that gives the value instead of the column">Expression</th>
            <th className="w-[20%] py-2">Target</th>
            <th className="py-2">Type</th>
            <th className="w-10 py-2 text-center">Null</th>
            <th className="w-10 py-2 text-center">Key</th>
          </tr>
        </thead>
        <tbody>
          {columns.map((column, index) => (
            <tr key={column.source ?? `new-${index}`} className={`border-t border-(--c-252a33) ${column.include ? '' : 'opacity-50'}`}>
              <td className="pl-4">
                <input type="checkbox" aria-label={`Copy ${column.source ?? column.target}`} checked={column.include} onChange={(event) => set(index, { include: event.target.checked })} />
              </td>
              <td className="truncate py-1 pr-2" title={`${column.source ?? ''} ${column.sourceType}`}>
                {column.source ? (
                  <>
                    <span className="text-gray-200">{column.source}</span> <span className="font-mono text-[10px] text-gray-500">{column.sourceType}</span>
                  </>
                ) : (
                  <button type="button" onClick={() => onChange(columns.filter((_, position) => position !== index))} className="flex items-center gap-1 text-gray-500 hover:text-white">
                    <Trash2 size={11} /> Expression only
                  </button>
                )}
              </td>
              <td className="pr-2">
                <div className="flex items-center">
                  <input value={column.expression ?? ''} aria-label={`Expression for ${column.target}`} placeholder={column.source ? '' : 'CURRENT_TIMESTAMP'} onChange={(event) => set(index, { expression: event.target.value || null })} className={`${cell} font-mono`} />
                  {column.source && (
                    <button
                      type="button"
                      title="Usual conversions"
                      aria-label={`Conversions for ${column.source}`}
                      onClick={(event) => {
                        const { left, bottom } = event.currentTarget.getBoundingClientRect();
                        setMenu({ x: left, y: bottom + 4, index });
                      }}
                      className="rounded p-1 text-gray-600 hover:bg-white/5 hover:text-white"
                    >
                      <Sparkles size={12} />
                    </button>
                  )}
                </div>
              </td>
              <td className="pr-2">
                {creates && !plan.exists ? (
                  <input value={column.target} aria-label="Target column" onChange={(event) => set(index, { target: event.target.value })} className={cell} />
                ) : (
                  <select
                    value={targetTypes.has(column.target) ? column.target : ''}
                    aria-label="Target column"
                    onChange={(event) => {
                      const chosen = targetTypes.get(event.target.value);
                      set(index, chosen ? { target: chosen.name, targetType: chosen.dataType, nullable: chosen.nullable, key: chosen.key, include: true } : { include: false });
                    }}
                    className={cell}
                  >
                    <option value="">Not copied</option>
                    {plan.targetColumns.map((item) => (
                      <option key={item.name} value={item.name}>{item.name}</option>
                    ))}
                  </select>
                )}
              </td>
              <td className="pr-2">
                <input value={column.targetType} aria-label={`Type of ${column.target}`} disabled={!creates} onChange={(event) => set(index, { targetType: event.target.value })} className={`${cell} font-mono`} />
              </td>
              <td className="text-center">
                <input type="checkbox" aria-label={`${column.target} may be NULL`} checked={column.nullable && !column.key} disabled={!creates || column.key} onChange={(event) => set(index, { nullable: event.target.checked })} />
              </td>
              <td className="text-center">
                <button type="button" aria-pressed={column.key} aria-label={`${column.target} is part of the key`} disabled={!creates} onClick={() => set(index, { key: !column.key })} className={`p-1 ${column.key ? 'text-amber-400' : 'text-gray-600 enabled:hover:text-gray-300'}`}>
                  <Key size={12} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        onClick={() => {
          const free = plan.targetColumns.find((item) => !columns.some((column) => column.include && column.target === item.name));
          onChange([...columns, { source: null, expression: '', sourceType: '', target: free?.name ?? 'new_column', targetType: free?.dataType ?? (columns[0]?.targetType || 'INTEGER'), nullable: free?.nullable ?? true, key: false, include: true }]);
        }}
        className="m-3 flex items-center gap-1.5 text-[11px] text-blue-400 hover:text-blue-300"
      >
        <Plus size={12} /> Column from an expression
      </button>
    </div>
  );
}

function Rows({
  source,
  plan,
  isQuery,
  queryText,
  onQueryText,
  onReadQuery,
  onWhere,
}: {
  source: SchemaRef;
  plan: MigrationTablePlan;
  isQuery: boolean;
  queryText: string;
  onQueryText: (text: string) => void;
  onReadQuery: () => void;
  onWhere: (where: string) => void;
}) {
  const [preview, setPreview] = useState<{ data: MigrationPreview | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: false });
  const extensions = useMemo(() => sql({ schema: { T: plan.table.columns.flatMap((column) => column.source ?? []) }, defaultTable: 'T' }), [plan.table.columns]);
  const changedQuery = isQuery && queryText !== (plan.table.query ?? '');

  const load = async (count: boolean) => {
    if (plan.error) return;
    setPreview((before) => ({ ...before, loading: true, error: null }));
    try {
      const data = await migrationsApi.preview(source, plan.table, count);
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
                    {preview.data.columns.map((name) => (
                      <th key={name} className="whitespace-nowrap border-r border-(--c-252a33) px-2 py-1.5 text-left font-medium text-gray-400">{name}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="font-mono">
                  {preview.data.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-t border-(--c-252a33)">
                      {row.map((value, index) => (
                        <td key={index} className="max-w-72 truncate border-r border-(--c-252a33) px-2 py-1 text-gray-300">{value ?? <span className="text-gray-600">NULL</span>}</td>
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

function Ddl({ target, table, targetType, onChange }: { target: SchemaRef; table: MigrationTable; targetType: DatabaseType; onChange: (patch: Partial<MigrationTable>) => void }) {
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
      <div className="px-4 py-2 text-[11px] text-gray-500">Run once the rows are in, because an index slows down loading. Separate statements with an empty line. Foreign keys are not created.</div>
      <div className="min-h-0 flex-[2] border-t border-(--c-252a33)">
        <After value={table.after} onChange={(after) => onChange({ after })} extensions={extensions} />
      </div>
    </div>
  );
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
