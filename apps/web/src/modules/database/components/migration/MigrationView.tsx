import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectionProfile, DatabaseTable, MigrationDefinition, MigrationNaming, MigrationOptions, MigrationRunSummary, MigrationTable, MigrationTablePlan } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../../core/api/client';
import { ArrowLeftRight, History, Loader2, Play, Plus, Table2, X } from '../../../../core/icons';
import { confirmDialog } from '../../../../core/lib/dialogs';
import { connectionSafety } from '../../../../core/lib/environments';
import { connectionsApi } from '../../api/connections';
import { migrationsApi } from '../../api/migrations';
import { aboutText, canMigrate, DEFAULT_MIGRATION_OPTIONS, destroys, startProblem, withChoices } from '../../lib/migration';
import type { MigrationTab, TableTab } from '../../tabs';
import SchemaPicker from '../SchemaPicker';
import MigrationOptionsPanel from './MigrationOptionsPanel';
import MigrationRunView from './MigrationRunView';
import MigrationRuns from './MigrationRuns';
import MigrationTableDetails from './MigrationTableDetails';

interface MigrationViewProps {
  tab: MigrationTab;
  connections: ConnectionProfile[];
  /** Whether the tab is on screen: a run is asked for only then. */
  active: boolean;
  onChange: (patch: Partial<MigrationTab>) => void;
  onOpenTable: (connectionId: string, schema: string, table: string, type: 'table' | 'view', view?: TableTab['view']) => void;
}

/** A table to copy: selected in the list, or a query written by the user. */
interface Item {
  key: string;
  source?: string;
  query?: string;
  /** Name in the target when the user chose one. */
  target?: string;
  /** Choices of an earlier migration, put on the plan when it arrives. */
  earlier?: MigrationTable;
}

/** Tables planned with one request, so that the first ones appear soon. */
const PLAN_BATCH = 12;

const NAMING: Array<[MigrationNaming, string]> = [
  ['target', 'As usual in the target'],
  ['keep', 'Same as the source'],
  ['upper', 'UPPER CASE'],
  ['lower', 'lower case'],
];

export default function MigrationView({ tab, connections, active, onChange, onOpenTable }: MigrationViewProps) {
  const usable = useMemo(() => connections.filter((connection) => canMigrate(connection.type)), [connections]);
  const [sourceTables, setSourceTables] = useState<{ key: string; tables: DatabaseTable[]; error: string | null } | null>(null);
  const [items, setItems] = useState<Item[]>(() => tab.tables.map((source) => ({ key: source, source })));
  const [plans, setPlans] = useState<Record<string, MigrationTablePlan>>({});
  const [naming, setNaming] = useState<MigrationNaming>('target');
  const [options, setOptions] = useState<MigrationOptions>(DEFAULT_MIGRATION_OPTIONS);
  const [name, setName] = useState('');
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(tab.tables[0] ?? null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [showRuns, setShowRuns] = useState(false);

  const { source, target } = tab;
  const ready = Boolean(source?.schema && target?.schema);
  const sourceKey = source?.schema ? `${source.connectionId}|${source.schema}` : '';
  const planKey = ready ? `${sourceKey}>${target!.connectionId}|${target!.schema}|${naming}` : '';
  const connectionOf = (id: string | undefined) => connections.find((connection) => connection.id === id);
  const sourceType = connectionOf(source?.connectionId)?.type;
  const targetConnection = connectionOf(target?.connectionId);

  useEffect(() => {
    if (!source?.schema) return;
    let cancelled = false;
    connectionsApi.getTables(source.connectionId, source.schema).then(
      ({ tables }) => !cancelled && setSourceTables({ key: sourceKey, tables, error: null }),
      (loadError: unknown) => !cancelled && setSourceTables({ key: sourceKey, tables: [], error: errorMessage(loadError, 'Tables could not be loaded.') }),
    );
    return () => {
      cancelled = true;
    };
    // `sourceKey` stands for the source.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  // Another database or naming: everything is planned again.
  const [plannedKey, setPlannedKey] = useState(planKey);
  if (plannedKey !== planKey) {
    setPlannedKey(planKey);
    setPlans({});
  }

  const waiting = ready ? items.filter((item) => !plans[item.key]) : [];
  const nextBatch = waiting.slice(0, PLAN_BATCH);
  const batchId = nextBatch.map((item) => `${item.key}\u0001${item.target ?? ''}`).join('\u0002');
  const latest = useRef({ nextBatch, planKey });
  useEffect(() => {
    latest.current = { nextBatch, planKey };
  });
  useEffect(() => {
    if (!batchId || !source || !target) return;
    const { nextBatch: batch } = latest.current;
    let cancelled = false;
    migrationsApi.plan({ source, target, naming, tables: batch.map(({ source: table, query, target: wanted }) => ({ source: table, query, target: wanted })) }).then(
      (made) => {
        if (cancelled) return;
        setPlans((before) => ({
          ...before,
          ...Object.fromEntries(batch.map((item, index) => [item.key, item.earlier ? withChoices(made[index], item.earlier) : made[index]])),
        }));
      },
      (planError: unknown) => {
        if (cancelled) return;
        const message = errorMessage(planError, 'The tables could not be read.');
        setPlans((before) => ({ ...before, ...Object.fromEntries(batch.map((item) => [item.key, failedPlan(item, message)])) }));
      },
    );
    return () => {
      cancelled = true;
    };
    // `batchId` and `planKey` stand for the tables and the endpoints.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId, planKey]);

  const toggle = (table: string, on: boolean) => {
    setItems((before) => (on ? [...before, { key: table, source: table }] : before.filter((item) => item.key !== table)));
    if (!on) forget([table]);
    if (on) setSelected(table);
  };
  const forget = (keys: string[]) => setPlans((before) => Object.fromEntries(Object.entries(before).filter(([key]) => !keys.includes(key))));

  const changePlan = useCallback((key: string, plan: MigrationTablePlan) => setPlans((before) => ({ ...before, [key]: plan })), []);
  /** Plans the table again, for another target table or a changed query. */
  const planAgain = (key: string, patch: Partial<Item>) => {
    setItems((before) => before.map((item) => (item.key === key ? { ...item, ...patch, earlier: plans[key]?.error ? item.earlier : plans[key]?.table } : item)));
    forget([key]);
  };

  const addQuery = () => {
    const number = items.filter((item) => item.query !== undefined).length + 1;
    const key = `query:${crypto.randomUUID()}`;
    setItems((before) => [...before, { key, query: 'SELECT * FROM ', target: `query_${number}` }]);
    // Planned once the user has written it.
    setPlans((before) => ({ ...before, [key]: failedPlan({ key, query: 'SELECT * FROM ', target: `query_${number}` }, 'Write the query, then read its columns.') }));
    setSelected(key);
  };

  const chosen = items.flatMap((item) => (plans[item.key] ? [plans[item.key]] : []));
  const problem = !ready ? 'Choose the source and the target.' : waiting.length ? 'Reading the tables…' : startProblem(chosen, options);
  const safety = connectionSafety(targetConnection);

  const start = async () => {
    if (!source || !target) return;
    const destroyed = destroys(chosen);
    const production = safety.info?.label;
    if (destroyed.length || production) {
      const question = `Copy ${chosen.length} table${chosen.length === 1 ? '' : 's'} to ${targetConnection?.name} · ${target.schema}?`;
      const details = [...(production ? [`This connection is marked "${production}".`] : []), ...destroyed.slice(0, 12), ...(destroyed.length > 12 ? [`and ${destroyed.length - 12} more`] : [])];
      if (!(await confirmDialog({ title: 'Data Migration', message: `${question}\n\n${details.join('\n')}`, confirmLabel: 'Start', danger: destroyed.length > 0 }))) return;
    }
    setStarting(true);
    setError(null);
    try {
      const run = await migrationsApi.start({ name, source, target, options, tables: chosen.map(({ table }, index) => ({ ...table, id: String(index) })) });
      onChange({ runId: run.id });
    } catch (startError) {
      setError(errorMessage(startError, 'The migration could not be started.'));
    } finally {
      setStarting(false);
    }
  };

  const useAgain = (definition: MigrationDefinition) => {
    const again = definition.tables.map((table): Item => ({ key: table.source ?? `query:${crypto.randomUUID()}`, source: table.source ?? undefined, query: table.query ?? undefined, target: table.target, earlier: table }));
    setItems(again);
    setPlans({});
    setOptions(definition.options);
    setName(definition.name);
    setSelected(again[0]?.key ?? null);
    onChange({ source: definition.source, target: definition.target, connectionId: definition.target.connectionId, runId: null });
  };

  if (tab.runId) {
    return <MigrationRunView key={tab.runId} runId={tab.runId} active={active} onBack={() => onChange({ runId: null })} onUseAgain={useAgain} onOpenTable={onOpenTable} />;
  }

  const listed = sourceTables?.key === sourceKey ? sourceTables : null;
  const wanted = filter.trim().toLowerCase();
  const shown = (listed?.tables ?? []).filter((table) => table.name.toLowerCase().includes(wanted));
  const itemKeys = new Set(items.map((item) => item.key));
  const allShown = shown.length > 0 && shown.every((table) => itemKeys.has(table.name));
  const selectedItem = items.find((item) => item.key === selected);
  const selectedPlan = selectedItem && plans[selectedItem.key];

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318)">
      <div className="flex shrink-0 items-end gap-3 border-b border-(--c-292d36) bg-(--c-14171d) px-4 py-3">
        <SchemaPicker label="FROM" value={source} connections={usable} onChange={(value) => { onChange({ source: value }); if (value?.connectionId !== source?.connectionId || value?.schema !== source?.schema) { setItems([]); setPlans({}); } }} />
        <button
          type="button"
          onClick={() => {
            setItems([]);
            onChange({ source: target, target: source, connectionId: source?.connectionId ?? null });
          }}
          title="Swap source and target"
          className="mb-1 rounded p-1.5 text-gray-500 hover:bg-white/5 hover:text-white"
        >
          <ArrowLeftRight size={14} />
        </button>
        <SchemaPicker label="TO" value={target} connections={usable} onChange={(value) => onChange({ target: value, connectionId: value?.connectionId ?? null })} />
        <button
          type="button"
          onClick={() => setShowRuns(true)}
          className="flex h-8 items-center gap-1.5 rounded-md border border-(--c-303541) px-3 text-xs text-gray-200 hover:bg-white/5"
          title="Migrations that were run before: go on with one, or use its settings again"
        >
          <History size={13} />
          Earlier runs
        </button>
      </div>

      {showRuns && (
        <MigrationRuns
          onClose={() => setShowRuns(false)}
          onOpen={(run: MigrationRunSummary) => {
            setShowRuns(false);
            onChange({ runId: run.id });
          }}
        />
      )}

      {!source?.schema ? (
        <div className="flex flex-1 items-center justify-center p-8 text-center text-xs leading-6 text-gray-500">
          <div className="max-w-md">
            Choose where the data comes from and where it goes. Tables that are missing in the target are created with types that fit its database.
            <br />
            Rows are read without locking the source and written in short transactions.
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex w-64 shrink-0 flex-col border-r border-(--c-292d36)">
            <div className="flex shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 py-2">
              <input
                type="checkbox"
                aria-label="Select all listed tables"
                checked={allShown}
                disabled={shown.length === 0}
                onChange={(event) => {
                  const names = shown.map((table) => table.name);
                  if (event.target.checked) setItems((before) => [...before, ...names.filter((table) => !itemKeys.has(table)).map((table) => ({ key: table, source: table }))]);
                  else {
                    setItems((before) => before.filter((item) => !names.includes(item.key)));
                    forget(names);
                  }
                }}
              />
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder={`Filter ${listed?.tables.length ?? ''} tables`}
                aria-label="Filter tables"
                className="h-7 min-w-0 flex-1 rounded-md border border-(--c-303541) bg-(--c-1c2029) px-2 text-xs text-gray-200 outline-none"
              />
              <button type="button" onClick={addQuery} title="Copy the result of a query" className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-blue-400 hover:bg-white/5">
                <Plus size={12} />
                Query
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {!listed && <p className="px-3 py-2 text-xs text-gray-500">Loading tables…</p>}
              {listed?.error && <p className="px-3 py-2 text-xs text-red-400">{listed.error}</p>}
              {items
                .filter((item) => item.query !== undefined)
                .map((item) => (
                  <Row key={item.key} name={item.target ?? 'Query'} type="query" checked plan={plans[item.key]} waiting={waiting.includes(item)} active={selected === item.key} onSelect={() => setSelected(item.key)} onRemove={() => { setItems((before) => before.filter((other) => other.key !== item.key)); forget([item.key]); }} />
                ))}
              {shown.map((table) => (
                <Row
                  key={table.name}
                  name={table.name}
                  type={table.type}
                  checked={itemKeys.has(table.name)}
                  plan={plans[table.name]}
                  waiting={waiting.some((item) => item.key === table.name)}
                  active={selected === table.name}
                  onCheck={(on) => toggle(table.name, on)}
                  onSelect={() => (itemKeys.has(table.name) ? setSelected(table.name) : toggle(table.name, true))}
                />
              ))}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
            {selectedItem && selectedPlan && target ? (
              <MigrationTableDetails
                key={`${selectedItem.key}|${planKey}`}
                source={source}
                target={target}
                sourceType={sourceType!}
                targetType={targetConnection!.type}
                plan={selectedPlan}
                query={selectedItem.query}
                onChange={(plan) => changePlan(selectedItem.key, plan)}
                onPlanAgain={(patch) => planAgain(selectedItem.key, patch)}
              />
            ) : (
              <div className="flex flex-1 items-center justify-center gap-2 p-6 text-center text-xs text-gray-500">
                {selectedItem && ready ? (
                  <>
                    <Loader2 size={13} className="animate-spin" /> Reading {selectedItem.source ?? 'the query'}…
                  </>
                ) : ready ? (
                  'Select the tables to copy on the left.'
                ) : (
                  'Choose the target to see how the tables are created there.'
                )}
              </div>
            )}
          </div>

          <MigrationOptionsPanel
            options={options}
            onChange={setOptions}
            naming={naming}
            namings={NAMING}
            onNaming={setNaming}
            name={name}
            onName={setName}
            sourceType={sourceType}
          />
        </div>
      )}

      {source?.schema && (
        <div className="flex shrink-0 items-center gap-3 border-t border-(--c-292d36) bg-(--c-14171d) px-4 py-2.5 text-xs">
          <span className="text-gray-400">
            {items.length} table{items.length === 1 ? '' : 's'}
            {chosen.some((plan) => plan.estimatedRows !== null) && ` · about ${aboutText(chosen.reduce((sum, plan) => sum + (plan.estimatedRows ?? 0), 0))} rows`}
            {chosen.some((plan) => !plan.exists && !plan.error) && ` · ${chosen.filter((plan) => !plan.exists && !plan.error).length} will be created`}
          </span>
          <span className={`min-w-0 flex-1 truncate text-right ${error ? 'text-red-400' : 'text-gray-500'}`} title={error ?? problem ?? ''}>
            {error ?? (safety.readOnly ? 'The target connection is read-only.' : problem)}
          </span>
          <button
            type="button"
            disabled={problem !== null || starting || safety.readOnly}
            onClick={() => void start()}
            className="flex h-8 items-center gap-2 rounded-md bg-blue-600 px-4 font-medium text-[white] hover:bg-blue-500 disabled:opacity-50"
          >
            {starting ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            Start migration
          </button>
        </div>
      )}
    </div>
  );
}

function failedPlan(item: Item, error: string): MigrationTablePlan {
  const table: MigrationTable = item.earlier ?? { id: item.key, source: item.source ?? null, query: item.query ?? null, where: '', target: item.target ?? item.source ?? '', action: 'append', columns: [], ddl: null, after: [] };
  return { table: { ...table, query: item.query ?? table.query }, exists: false, ddl: '', targetColumns: [], estimatedRows: null, method: 'stream', warnings: [], error };
}

function Row({
  name,
  type,
  checked,
  plan,
  waiting,
  active,
  onCheck,
  onSelect,
  onRemove,
}: {
  name: string;
  type: 'table' | 'view' | 'query';
  checked: boolean;
  plan: MigrationTablePlan | undefined;
  waiting: boolean;
  active: boolean;
  onCheck?: (checked: boolean) => void;
  onSelect: () => void;
  onRemove?: () => void;
}) {
  const chip = !checked ? null : waiting ? null : plan?.error ? (
    <span className="text-red-400">!</span>
  ) : plan ? (
    <span className={plan.exists ? 'text-sky-400' : 'text-emerald-400'}>{plan.exists ? 'exists' : 'new'}</span>
  ) : null;
  return (
    <div className={`group flex items-center gap-2 px-3 py-1 text-xs ${active ? 'bg-(--c-252a34)' : 'hover:bg-white/5'}`}>
      {onCheck ? (
        <input type="checkbox" checked={checked} aria-label={`Copy ${name}`} onChange={(event) => onCheck(event.target.checked)} />
      ) : (
        <button type="button" title="Remove" aria-label={`Remove ${name}`} onClick={onRemove} className="text-gray-500 hover:text-white">
          <X size={12} />
        </button>
      )}
      <button type="button" onClick={onSelect} title={plan?.error ?? name} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
        <Table2 size={12} className={`shrink-0 ${type === 'view' ? 'text-purple-400' : type === 'query' ? 'text-amber-400' : 'text-sky-400'}`} />
        <span className={`truncate ${active ? 'text-white' : checked ? 'text-gray-200' : 'text-gray-400'}`}>{name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pl-2 text-[10px]">
          {plan && plan.estimatedRows !== null && <span className="tabular-nums text-gray-500">{aboutText(plan.estimatedRows)}</span>}
          {plan && plan.warnings.length > 0 && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title={`${plan.warnings.length} notes`} />}
          {checked && waiting ? <Loader2 size={11} className="animate-spin text-gray-500" /> : chip}
        </span>
      </button>
    </div>
  );
}
