import { sql } from '@codemirror/lang-sql';
import type { ConnectionProfile, MigrationColumn, MigrationDefinition, MigrationRun, MigrationTablePlan, MigrationUpdatePreview } from '@tiger-developer-platform/contracts';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { errorMessage } from '../../../core/api/client';
import CodeEditor from '../../../core/components/CodeEditor';
import { inputClass } from '../../../core/components/Modal';
import SchemaPicker from '../../../core/components/SchemaPicker';
import { hintClass, NumberField, Segmented, Toggle } from '../../../core/components/settingsControls';
import { Bookmark, History, Loader2, Pencil, Play, Plus, RefreshCw, X } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { connectionSafety } from '../../../core/lib/environments';
import { migrationsApi } from '../api';
import { canMigrate, countText, fromColumn, isFlagType, originOf, ruleText } from '../lib/migration';
import { canUpdate, definitionOf, draftOf, matchesOf, newColumn, updateProblem, updateSentence, writtenOf, type UpdateDraft } from '../lib/update';
import type { UpdateTab } from '../tabs';
import MigrationMappings from './MigrationMappings';
import MigrationRunView from './MigrationRunView';
import RuleDialog from './RuleDialog';
import TargetTablePicker from './TargetTablePicker';

interface UpdateViewProps {
  tab: UpdateTab;
  connections: ConnectionProfile[];
  active: boolean;
  onChange: (patch: Partial<UpdateTab>) => void;
  onOpenRun: (run: MigrationRun) => void;
  onUseAgain: (definition: MigrationDefinition) => void;
  onOpenTable: (connectionId: string, schema: string, table: string) => void;
  onHistory: () => void;
  onRunChanged: () => void;
}

const boxed = 'h-7 w-full rounded border border-(--c-303541) bg-(--c-1c2029) px-1.5 text-xs text-gray-200 outline-none focus:border-blue-500 disabled:opacity-50';
const tool = 'flex h-8 items-center gap-1.5 rounded-md border border-(--c-303541) px-3 text-xs text-gray-200 hover:bg-white/5 disabled:opacity-50';
const fieldLabel = 'mb-1.5 block text-xs font-medium text-(--c-9ca3af)';

type Columns = Pick<MigrationTablePlan, 'sourceColumns' | 'targetColumns' | 'error'>;

/** Prepares an update: which rows of a table get which values of another one. */
export default function UpdateView({ tab, connections, active, onChange, onOpenRun, onUseAgain, onOpenTable, onHistory, onRunChanged }: UpdateViewProps) {
  const { source, target, draft } = tab;
  const [read, setRead] = useState<{ key: string; columns: Columns } | null>(null);
  const [queryText, setQueryText] = useState(draft.query ?? '');
  const [preview, setPreview] = useState<{ id: string; data: MigrationUpdatePreview | null; error: string | null; loading: boolean }>({ id: '', data: null, error: null, loading: false });
  const [ruleOf, setRuleOf] = useState<number | null>(null);
  const [showMappings, setShowMappings] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = (patch: Partial<UpdateDraft>) => onChange({ draft: { ...draft, ...patch } });
  const setUpdate = (patch: Partial<UpdateDraft['update']>) => change({ update: { ...draft.update, ...patch } });
  const setColumn = (column: MigrationColumn, next: MigrationColumn | null) => change({ columns: draft.columns.flatMap((item) => (item === column ? (next ? [next] : []) : [item])) });

  const from = draft.query !== null ? draft.query.trim() : draft.source;
  const readKey = source?.schema && target?.schema && from && draft.target ? JSON.stringify([source, target, draft.source, draft.query, draft.target]) : '';
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  });
  useEffect(() => {
    if (!readKey || !source || !target) return;
    const { source: table, query, target: name } = latest.current;
    let cancelled = false;
    migrationsApi.plan({ source, target, naming: 'target', tables: [{ ...(query !== null ? { query } : { source: table! }), target: name }] }).then(
      ([plan]) => !cancelled && setRead({ key: readKey, columns: plan.exists || plan.error ? plan : { ...plan, error: `${name} was not found in the target.` } }),
      (readError: unknown) => !cancelled && setRead({ key: readKey, columns: { sourceColumns: [], targetColumns: [], error: errorMessage(readError, 'The tables could not be read.') } }),
    );
    return () => {
      cancelled = true;
    };
    // `readKey` stands for both tables.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey]);
  const columns = read?.key === readKey ? read.columns : null;
  const sourceEditor = useMemo(() => sql({ schema: { T: (columns?.sourceColumns ?? []).map((column) => column.name) }, defaultTable: 'T' }), [columns]);
  const targetEditor = useMemo(() => sql({ schema: { T: (columns?.targetColumns ?? []).map((column) => column.name) }, defaultTable: 'T' }), [columns]);

  if (tab.runId) {
    return <MigrationRunView key={tab.runId} runId={tab.runId} active={active} onBack={() => onChange({ runId: null })} onUseAgain={onUseAgain} onOpenTable={onOpenTable} onOpenRun={onOpenRun} onRunChanged={onRunChanged} />;
  }

  const targetConnection = connections.find((connection) => connection.id === target?.connectionId);
  const safety = connectionSafety(targetConnection);
  const problem = !source?.schema || !target?.schema ? 'Choose where the values come from and which schema has the table to update.' : !from || !draft.target ? 'Choose both tables.' : !columns ? 'Reading the columns…' : (columns.error ?? updateProblem(draft, columns));
  const definition = !problem && columns ? definitionOf(draft, source!, target!, columns) : null;
  const id = definition ? JSON.stringify(definition) : '';
  const current = preview.id === id && id ? preview : null;

  const load = async (count: boolean) => {
    if (!definition) return;
    setPreview({ id, data: null, error: null, loading: true });
    try {
      const data = await migrationsApi.previewUpdate(definition, count);
      setPreview({ id, data, error: null, loading: false });
    } catch (previewError) {
      setPreview({ id, data: null, error: errorMessage(previewError, 'The rows could not be read.'), loading: false });
    }
  };
  const start = async () => {
    if (!definition || !target) return;
    const changes = current?.data?.counts?.changes;
    const lines = [
      ...(safety.info ? [`This connection is marked "${safety.info.label}".`] : []),
      updateSentence(draft),
      ...(changes != null ? [`About ${countText(changes)} rows change.`] : []),
      draft.update.keepOld ? 'The old values are kept in a new table of the target, so that the update can be undone.' : 'The old values are not kept: this cannot be undone here.',
    ];
    if (!(await confirmDialog({ title: 'Update Migration', message: `Update ${draft.target} in ${targetConnection?.name} · ${target.schema}?\n\n${lines.join('\n')}`, confirmLabel: 'Update', danger: !draft.update.keepOld }))) return;
    setStarting(true);
    setError(null);
    try {
      const run = await migrationsApi.start(definition);
      onChange({ runId: run.id });
      onRunChanged();
    } catch (startError) {
      setError(errorMessage(startError, 'The update could not be started.'));
    } finally {
      setStarting(false);
    }
  };

  const matches = matchesOf(draft);
  const written = writtenOf(draft);
  const used = new Set(draft.columns.map((column) => column.target));
  const targetChoices = (column: MigrationColumn) => (columns?.targetColumns ?? []).filter((item) => !item.generated && (item.name === column.target || !used.has(item.name)));
  const pickTarget = (column: MigrationColumn, name: string) => {
    const found = columns?.targetColumns.find((item) => item.name === name);
    setColumn(column, { ...column, target: name, targetType: found?.dataType ?? '', nullable: found?.nullable ?? true, key: found?.key ?? false });
  };
  const pickValue = (column: MigrationColumn, value: string) => {
    const plain = { ...column, source: null, sourceType: '', expression: null, fixed: null, rule: null, include: true };
    if (value === 'fixed') setColumn(column, { ...plain, fixed: isFlagType(column.targetType) ? 'true' : '' });
    else if (value === 'sql') setColumn(column, { ...plain, expression: column.source ? `T.${column.source}` : '' });
    else if (value === 'rule') setRuleOf(draft.columns.indexOf(column));
    else setColumn(column, { ...fromColumn(column, columns?.sourceColumns.find((item) => `c:${item.name}` === value)), include: true });
  };
  const applyDefinition = (saved: MigrationDefinition) => {
    const next = draftOf(saved);
    setQueryText(next.query ?? '');
    const own = (side: MigrationDefinition['source']) => (connections.some((connection) => connection.id === side.connectionId) ? side : null);
    onChange({ source: source?.schema ? source : own(saved.source), target: target?.schema ? target : own(saved.target), draft: next });
  };

  const targetSelect = (column: MigrationColumn, label: string) => (
    <select value={column.target} aria-label={label} onChange={(event) => pickTarget(column, event.target.value)} className={boxed}>
      <option value="">Target column…</option>
      {column.target && !columns?.targetColumns.some((item) => item.name === column.target) && <option value={column.target}>{column.target}</option>}
      {targetChoices(column).map((item) => (
        <option key={item.name} value={item.name}>{item.name} — {item.dataType}</option>
      ))}
    </select>
  );
  const valueSelect = (column: MigrationColumn) => {
    const kind = originOf(column);
    return (
      <select value={kind === 'column' ? `c:${column.source}` : kind} aria-label={`Value of ${column.target || 'the column'}`} onChange={(event) => pickValue(column, event.target.value)} className={boxed}>
        <option value="none">{column.match ? 'Source column…' : 'New value…'}</option>
        <optgroup label="Source columns">
          {kind === 'column' && !columns?.sourceColumns.some((item) => item.name === column.source) && <option value={`c:${column.source}`}>{column.source}</option>}
          {columns?.sourceColumns.map((item) => (
            <option key={item.name} value={`c:${item.name}`}>{item.name} — {item.dataType}</option>
          ))}
        </optgroup>
        <optgroup label="Other">
          {!column.match && <option value="rule">Rule (if … then …)</option>}
          {!column.match && <option value="fixed">Fixed value</option>}
          <option value="sql">SQL expression</option>
        </optgroup>
      </select>
    );
  };
  const valueDetail = (column: MigrationColumn) => {
    const kind = originOf(column);
    if (kind === 'fixed') return <input value={column.fixed!} aria-label={`Fixed value of ${column.target}`} placeholder="empty text" onChange={(event) => setColumn(column, { ...column, fixed: event.target.value })} className={boxed} />;
    if (kind === 'sql') return <input value={column.expression!} aria-label={`Expression for ${column.target}`} placeholder="CURRENT_TIMESTAMP, T.A || T.B …" title="SQL of the source database; its table is called T" onChange={(event) => setColumn(column, { ...column, expression: event.target.value })} className={`${boxed} font-mono`} />;
    if (kind === 'rule')
      return (
        <button type="button" onClick={() => setRuleOf(draft.columns.indexOf(column))} title={ruleText(column.rule!)} className="flex h-7 w-full min-w-0 items-center gap-1.5 rounded px-1.5 text-left text-blue-300 hover:bg-white/5">
          <Pencil size={11} className="shrink-0" /> <span className="truncate">{ruleText(column.rule!)}</span>
        </button>
      );
    return null;
  };
  const removeButton = (column: MigrationColumn) => (
    <button type="button" aria-label={`Remove ${column.target || 'the column'}`} onClick={() => setColumn(column, null)} className="shrink-0 rounded p-1 text-gray-600 hover:text-red-400">
      <X size={13} />
    </button>
  );
  const add = (match: boolean) => (
    <button type="button" disabled={!columns || Boolean(columns.error)} onClick={() => change({ columns: [...draft.columns, newColumn(match)] })} className="flex items-center gap-1.5 text-blue-400 hover:text-blue-300 disabled:opacity-40">
      <Plus size={12} /> {match ? (matches.length ? 'And another column' : 'Choose columns') : 'Add a column'}
    </button>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318) text-xs">
      <div className="flex shrink-0 flex-wrap items-end gap-x-3 gap-y-2 border-b border-(--c-292d36) bg-(--c-14171d) px-4 py-3">
        <div className="flex min-w-56 flex-1">
          <SchemaPicker label="VALUES FROM" value={source} connections={connections.filter((connection) => canMigrate(connection.type))} onChange={(value) => onChange({ source: value, ...(!target && value?.schema && canUpdate(connections.find((item) => item.id === value.connectionId)!.type) && { target: value }) })} />
        </div>
        <div className="flex min-w-56 flex-1">
          <SchemaPicker label="TABLE TO UPDATE IN" value={target} connections={connections.filter((connection) => canUpdate(connection.type))} onChange={(value) => onChange({ target: value })} />
        </div>
        <button type="button" onClick={() => setShowMappings(true)} className={tool} title="Keep this update under a name, or use one that was kept"><Bookmark size={13} /> Mappings</button>
        <button type="button" onClick={onHistory} className={tool} title="Everything that was run"><History size={13} /> History</button>
      </div>
      {showMappings && <MigrationMappings kind="update" definition={definition} onClose={() => setShowMappings(false)} onSaved={onRunChanged} onUse={(mapping) => { setShowMappings(false); applyDefinition(mapping.definition); }} />}
      {ruleOf !== null && columns && draft.columns[ruleOf] && (
        <RuleDialog
          target={draft.columns[ruleOf].target}
          targetType={draft.columns[ruleOf].targetType}
          rule={draft.columns[ruleOf].rule ?? null}
          columns={columns.sourceColumns}
          first={draft.columns[ruleOf].source}
          onClose={() => setRuleOf(null)}
          onSave={(rule) => {
            setColumn(draft.columns[ruleOf], { ...draft.columns[ruleOf], source: null, sourceType: '', expression: null, fixed: null, rule, include: true });
            setRuleOf(null);
          }}
        />
      )}

      {!source?.schema || !target?.schema ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center leading-6 text-gray-500">
          <p className="max-w-md">
            Fills columns of a table with values of another one, for example the new id of a parent in its children. Choose where the values come from and where the table to update is; both can be the same schema.
            <br />
            Rows are only changed: none is added or deleted.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-y-auto">
            <Step title="Tables">
              <div className="grid grid-cols-1 gap-x-8 gap-y-3 lg:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center gap-3 text-gray-500">
                    Take the values from
                    <Segmented compact label="Values from" value={draft.query === null ? 'table' : 'query'} options={[['table', 'Table'], ['query', 'Query']]} onChange={(kind) => change({ query: kind === 'query' ? queryText : null })} />
                  </div>
                  {draft.query === null ? (
                    <TargetTablePicker key={`${source.connectionId}|${source.schema}`} target={source} value={draft.source ?? ''} onPick={(name) => change({ source: name })} existing label="Source table" />
                  ) : (
                    <>
                      <div className="h-24 overflow-hidden rounded-md border border-(--c-303541)">
                        <CodeEditor value={queryText} onChange={setQueryText} onRun={() => change({ query: queryText })} extensions={sourceEditor} placeholder="SELECT … FROM …" ariaLabel="Query" />
                      </div>
                      {queryText !== draft.query && <button type="button" onClick={() => change({ query: queryText })} className="mt-1.5 rounded-md bg-blue-600 px-3 py-1 text-[white] hover:bg-blue-500">Read columns</button>}
                    </>
                  )}
                </div>
                <div>
                  <div className="mb-1.5 flex h-7 items-center text-gray-500">Update</div>
                  <TargetTablePicker key={`${target.connectionId}|${target.schema}`} target={target} value={draft.target} onPick={(name) => change({ target: name })} existing label="Table to update" />
                </div>
              </div>
              {readKey && !columns && <p className="mt-2 flex items-center gap-2 text-gray-500"><Loader2 size={12} className="animate-spin" /> Reading the columns…</p>}
              {columns?.error && <p className="mt-2 text-red-400">{columns.error}</p>}
            </Step>

            <Step title="Which rows belong together" hint="A row of the target is updated with the row of the source that has the same values here.">
              <div className="space-y-1.5">
                {matches.map((column, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <div className="w-[38%]">{targetSelect(column, 'Target column that finds the rows')}</div>
                    <span className="text-gray-500">=</span>
                    <div className="w-[38%]">{valueSelect(column)}</div>
                    <div className="min-w-0 flex-1">{valueDetail(column)}</div>
                    {removeButton(column)}
                  </div>
                ))}
                {add(true)}
              </div>
            </Step>

            <Step title="Columns to update">
              <div className="space-y-1.5">
                {written.map((column, index) => (
                  <div key={index} className="flex flex-wrap items-center gap-2">
                    <div className="w-[38%]">{targetSelect(column, 'Column to update')}</div>
                    <span className="text-gray-500">←</span>
                    <div className="w-[38%]">{valueSelect(column)}</div>
                    <label className="flex min-w-0 flex-1 items-center gap-1.5 text-gray-400" title="Rows in which this column has a value already are left as they are">
                      <input type="checkbox" checked={column.onlyEmpty ?? false} onChange={(event) => setColumn(column, { ...column, onlyEmpty: event.target.checked })} />
                      <span className="truncate">only if empty</span>
                    </label>
                    {removeButton(column)}
                    {['fixed', 'sql', 'rule'].includes(originOf(column)) && <div className="ml-[calc(38%+1.6rem)] w-[38%]">{valueDetail(column)}</div>}
                  </div>
                ))}
                {add(false)}
              </div>
            </Step>

            <Step title="Conditions" hint="SQL without WHERE; the table is called T. Empty: all rows.">
              <div className="grid grid-cols-1 gap-x-8 gap-y-3 lg:grid-cols-2">
                <Condition label="Rows of the source to use" value={draft.where} placeholder="STATUS = 'ACTIVE'" extensions={sourceEditor} onChange={(where) => change({ where })} />
                <Condition label="Rows of the target to update" value={draft.update.targetWhere} placeholder="T.CREATED_AT >= DATE '2024-01-01'" extensions={targetEditor} onChange={(targetWhere) => setUpdate({ targetWhere })} />
              </div>
            </Step>

            <Step title="Preview" hint={problem ? undefined : updateSentence(draft)}>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" disabled={!definition || preview.loading} onClick={() => void load(false)} className={tool}>
                  {preview.loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />} Preview
                </button>
                <button type="button" disabled={!definition || preview.loading} onClick={() => void load(true)} title="Reads both tables as a whole: on large ones it can take minutes" className="text-blue-400 hover:text-blue-300 disabled:opacity-40">Preview and count</button>
                {current?.error && <span className="min-w-0 flex-1 text-red-400">{current.error}</span>}
              </div>
              {current?.data && <Preview data={current.data} />}
            </Step>
          </div>

          <aside aria-label="Update settings" className="w-64 shrink-0 space-y-5 overflow-y-auto border-l border-(--c-292d36) p-4">
            <div>
              <label htmlFor={`${tab.id}-name`} className={fieldLabel}>Name</label>
              <input id={`${tab.id}-name`} value={draft.name} maxLength={200} placeholder="Optional" onChange={(event) => change({ name: event.target.value })} className={inputClass} />
            </div>
            <div>
              <label htmlFor={`${tab.id}-duplicates`} className={fieldLabel}>Several source rows for one value</label>
              <select id={`${tab.id}-duplicates`} value={draft.update.duplicates} onChange={(event) => setUpdate({ duplicates: event.target.value as UpdateDraft['update']['duplicates'] })} className={inputClass}>
                <option value="stop">Stop before any change</option>
                <option value="skip">Leave their rows alone</option>
                <option value="highest">Use the one with the highest…</option>
                <option value="lowest">Use the one with the lowest…</option>
              </select>
              {(draft.update.duplicates === 'highest' || draft.update.duplicates === 'lowest') && (
                <select value={draft.update.orderBy ?? ''} aria-label="Column that decides" onChange={(event) => setUpdate({ orderBy: event.target.value || null })} className={`${inputClass} mt-2`}>
                  <option value="">Choose a source column…</option>
                  {columns?.sourceColumns.map((column) => <option key={column.name} value={column.name}>{column.name}</option>)}
                </select>
              )}
              <p className={hintClass}>With several rows it is not clear which value is right.</p>
            </div>
            <Toggle checked={draft.update.keepOld} onChange={(keepOld) => setUpdate({ keepOld })} label="Keep the old values" hint="In a new table of the target, so that the update can be undone. Takes about twice as long." />
            <Toggle checked={draft.update.skipSame} onChange={(skipSame) => setUpdate({ skipSame })} label="Leave equal rows alone" hint="Rows that have the new values already are not written again." />
            <div>
              <label htmlFor={`${tab.id}-part`} className={fieldLabel}>Rows looked at per transaction</label>
              <NumberField id={`${tab.id}-part`} className="w-32" value={draft.update.rowsPerPart} min={1000} max={1_000_000_000} step={100_000} onChange={(rowsPerPart) => setUpdate({ rowsPerPart })} />
              <p className={hintClass}>Fewer rows are locked for a shorter time, but the source is read again for every transaction. After a stop, finished ones stay.</p>
            </div>
          </aside>
        </div>
      )}

      {source?.schema && target?.schema && (
        <div className="flex shrink-0 items-center gap-3 border-t border-(--c-292d36) bg-(--c-14171d) px-4 py-2.5">
          <span className={`min-w-0 flex-1 truncate text-right ${error ? 'text-red-400' : 'text-gray-500'}`} title={error ?? problem ?? ''}>{error ?? (safety.readOnly ? 'The target connection is read-only.' : problem)}</span>
          <button type="button" disabled={!definition || starting || safety.readOnly} onClick={() => void start()} className="flex h-8 items-center gap-2 rounded-md bg-blue-600 px-4 font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">
            {starting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} Start update
          </button>
        </div>
      )}
    </div>
  );
}

const Step = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <section aria-label={title} className="border-b border-(--c-252a33) px-5 py-4">
    <h3 className="text-[13px] font-semibold text-gray-100">{title}</h3>
    {hint && <p className="mt-0.5 text-[11px] leading-5 text-gray-500">{hint}</p>}
    <div className="mt-3">{children}</div>
  </section>
);

const Condition = ({ label, value, placeholder, extensions, onChange }: { label: string; value: string; placeholder: string; extensions: ReturnType<typeof sql>; onChange: (value: string) => void }) => (
  <div>
    <div className="mb-1.5 text-gray-500">{label}</div>
    <div className="h-16 overflow-hidden rounded-md border border-(--c-303541)">
      <CodeEditor value={value} onChange={onChange} extensions={extensions} placeholder={placeholder} ariaLabel={label} />
    </div>
  </div>
);

function Preview({ data }: { data: MigrationUpdatePreview }) {
  const { counts } = data;
  const cell = 'max-w-64 truncate border-r border-(--c-252a33) px-2 py-1';
  const shown = (value: string | null) => value ?? <span className="text-gray-600">NULL</span>;
  return (
    <div className="mt-3 space-y-3">
      {counts && (
        <dl className="flex flex-wrap gap-x-8 gap-y-2">
          {([
            ['Rows of the source', counts.source, false],
            ['Values with several source rows', counts.duplicates, counts.duplicates > 0],
            ['Target rows with a match', counts.matched, false],
            ['Rows that change', counts.changes, false],
          ] as const).map(([label, value, warn]) => (
            <div key={label}>
              <dt className="text-[11px] text-gray-500">{label}</dt>
              <dd className={`text-base font-semibold tabular-nums ${warn ? 'text-amber-400' : 'text-gray-100'}`}>{value === null ? <span className="text-xs font-normal text-gray-500">known while it runs</span> : countText(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {data.rows.length > 0 ? (
        <div className="max-h-80 overflow-auto rounded-md border border-(--c-252a33)">
          <table className="w-full">
            <thead className="sticky top-0 bg-(--c-14171d) text-left text-gray-400">
              <tr>
                {data.rows.some((row) => row.key) && <th className={`${cell} font-medium`}>Key</th>}
                {data.match.map((name) => <th key={name} className={`${cell} font-medium`}>{name}</th>)}
                {data.set.map((name) => <th key={name} className={`${cell} font-medium text-amber-400`}>{name}</th>)}
              </tr>
            </thead>
            <tbody className="font-mono text-gray-300">
              {data.rows.map((row, index) => (
                <tr key={index} className="border-t border-(--c-252a33)">
                  {data.rows.some((item) => item.key) && <td className={`${cell} text-gray-500`}>{row.key}</td>}
                  {row.match.map((value, position) => <td key={position} className={cell}>{shown(value)}</td>)}
                  {row.after.map((value, position) => (
                    <td key={position} className={cell} title={`${row.before[position] ?? 'NULL'} → ${value ?? 'NULL'}`}>
                      <span className="text-gray-500">{row.before[position] ?? 'NULL'} → </span>
                      <span className={row.before[position] === value ? '' : 'text-emerald-400'}>{shown(value)}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-amber-400">{data.method === 'inside' ? 'No row would change: nothing matches, or all rows have the new values already.' : 'None of the first rows of the source has a match in the target.'}</p>
      )}
      <p className="text-gray-500">
        {data.method === 'inside'
          ? 'The database joins both tables itself: no rows travel over the network.'
          : `${data.reason} The rows of the source are first copied to a work table in the target, which is dropped at the end. The user of the target needs the right to create tables.`}
      </p>
      <details>
        <summary className="cursor-pointer text-gray-400 hover:text-gray-200">SQL that changes the rows</summary>
        <pre className="mt-2 max-h-48 select-text overflow-auto whitespace-pre-wrap break-words rounded-md border border-(--c-252a33) p-3 font-mono text-[11px] text-gray-300">{data.sql}</pre>
      </details>
    </div>
  );
}
