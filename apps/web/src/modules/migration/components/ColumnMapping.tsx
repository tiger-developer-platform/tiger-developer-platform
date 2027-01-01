import { useEffect, useState } from 'react';
import type { DatabaseType, MigrationColumn, MigrationTablePlan } from '@tiger-developer-platform/contracts';

import ContextMenu from '../../../core/components/ContextMenu';
import { Key, Pencil, Plus, Sparkles, Trash2 } from '../../../core/icons';
import { databasesApi, type SchemaRef } from '../../../core/api/databases';
import { expressionPresets, fromColumn, isFlagType, isNumberType, lookupText, missingColumns, originOf, ruleText, unusedColumns } from '../lib/migration';
import LookupDialog from './LookupDialog';
import RuleDialog from './RuleDialog';

const cell = 'h-7 w-full rounded border border-transparent bg-transparent px-1.5 text-xs text-gray-200 outline-none hover:border-(--c-303541) focus:border-blue-500 disabled:opacity-60';
const boxed = 'h-7 w-full rounded border border-(--c-303541) bg-(--c-1c2029) px-1.5 text-xs outline-none focus:border-blue-500';

const quoteFor = (type: DatabaseType) => (name: string) =>
  type === 'mysql' || type === 'mariadb' || type === 'clickhouse' ? `\`${name.replace(/`/g, '``')}\`` : type === 'mssql' ? `[${name.replace(/\]/g, ']]')}]` : `"${name.replace(/"/g, '""')}"`;

/** Every column of the target and where its value comes from. For a table that is still to be created, also its names and types. */
export default function ColumnMapping({ plan, target, creates, sourceType, onChange }: { plan: MigrationTablePlan; target: SchemaRef; creates: boolean; sourceType: DatabaseType; onChange: (columns: MigrationColumn[]) => void }) {
  const { columns } = plan.table;
  const [menu, setMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  const [ruleOf, setRuleOf] = useState<number | null>(null);
  const [lookupOf, setLookupOf] = useState<number | null>(null);
  const sequences = useSequences(target);
  const reference = (name: string) => `T.${quoteFor(sourceType)(name)}`;
  const set = (index: number, patch: Partial<MigrationColumn>) => onChange(columns.map((column, position) => (position === index ? { ...column, ...patch } : column)));
  const missing = new Set(missingColumns(plan));
  const unused = unusedColumns(plan);
  const details = new Map(plan.targetColumns.map((column) => [column.name, column]));
  const sameName = (column: MigrationColumn) => plan.sourceColumns.find((item) => item.name.toLowerCase() === column.target.toLowerCase());
  const canMatch = columns.some((column) => originOf(column) === 'none' && sameName(column));

  const choose = (index: number, value: string) => {
    const column = columns[index];
    const plain = { ...column, fixed: null, rule: null, sequence: null, lookup: null, expression: null, include: true };
    if (value === 'none') set(index, fromColumn(column, undefined));
    else if (value === 'fixed') set(index, { ...plain, source: null, sourceType: '', fixed: isFlagType(column.targetType) ? 'true' : '' });
    else if (value.startsWith('s:')) set(index, { ...plain, source: null, sourceType: '', sequence: value.slice(2) });
    else if (value === 'sql') set(index, { ...plain, expression: column.source ? reference(column.source) : '' });
    // The column changes once the rule or lookup is there.
    else if (value === 'rule') setRuleOf(index);
    else if (value === 'lookup') setLookupOf(index);
    else set(index, fromColumn(column, plan.sourceColumns.find((item) => `c:${item.name}` === value)));
  };

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={expressionPresets(sourceType, columns[menu.index], reference(columns[menu.index].source ?? '')).map(({ label, expression }) => ({ label, onSelect: () => set(menu.index, { expression }) }))}
        />
      )}
      {ruleOf !== null && (
        <RuleDialog
          target={columns[ruleOf].target}
          targetType={columns[ruleOf].targetType}
          rule={columns[ruleOf].rule ?? null}
          columns={plan.sourceColumns}
          first={columns[ruleOf].source ?? sameName(columns[ruleOf])?.name ?? null}
          onClose={() => setRuleOf(null)}
          onSave={(rule) => {
            set(ruleOf, { source: null, sourceType: '', expression: null, fixed: null, sequence: null, lookup: null, rule, include: true });
            setRuleOf(null);
          }}
        />
      )}
      {lookupOf !== null && (
        <LookupDialog
          table={plan.table.target}
          column={columns[lookupOf].target}
          target={target}
          lookup={columns[lookupOf].lookup ?? null}
          sourceColumns={plan.sourceColumns}
          onClose={() => setLookupOf(null)}
          onSave={(lookup) => {
            set(lookupOf, { source: null, sourceType: '', expression: null, fixed: null, sequence: null, rule: null, lookup, include: true });
            setLookupOf(null);
          }}
        />
      )}
      <datalist id="mapping-flags">
        <option value="true" />
        <option value="false" />
      </datalist>
      <table className="w-full min-w-[540px] table-fixed text-xs">
        <thead className="sticky top-0 z-10 bg-(--c-14171d)">
          <tr className="text-left text-[10px] font-medium text-gray-500">
            <th className={`${creates ? 'w-[20%]' : 'w-[34%]'} py-2 pl-4`}>Target column</th>
            {creates && (
              <>
                <th className="w-[19%] py-2">Type</th>
                <th className="w-9 py-2 text-center">Null</th>
                <th className="w-9 py-2 text-center">Key</th>
              </>
            )}
            <th className="w-[25%] py-2">Value from</th>
            <th className="py-2" />
          </tr>
        </thead>
        <tbody>
          {columns.map((column, index) => {
            const kind = originOf(column);
            const detail = details.get(column.target);
            const known = plan.sourceColumns.some((item) => item.name === column.source);
            return (
              <tr key={index} className="border-t border-(--c-252a33)">
                <td className={creates ? 'pl-2.5 pr-2' : 'truncate py-1 pl-4 pr-2'} title={creates ? undefined : `${column.target} ${column.targetType}`}>
                  {creates ? (
                    <input value={column.target} aria-label="Target column" onChange={(event) => set(index, { target: event.target.value })} className={`${cell} ${kind === 'none' ? 'line-through opacity-50' : ''}`} />
                  ) : (
                    <>
                      <span className={missing.has(column.target) ? 'text-red-400' : 'text-gray-200'}>{column.target}</span>
                      {column.key && <Key size={10} className="mx-1 inline text-amber-400" aria-label="key" />}
                      {!column.nullable && <span className="text-red-400" title="It must have a value">*</span>} <span className="font-mono text-[10px] text-gray-500">{column.targetType}</span>
                    </>
                  )}
                </td>
                {creates && (
                  <>
                    <td className="pr-2">
                      <input value={column.targetType} aria-label={`Type of ${column.target}`} onChange={(event) => set(index, { targetType: event.target.value })} className={`${cell} font-mono`} />
                    </td>
                    <td className="text-center">
                      <input type="checkbox" aria-label={`${column.target} may be NULL`} checked={column.nullable && !column.key} disabled={column.key} onChange={(event) => set(index, { nullable: event.target.checked })} />
                    </td>
                    <td className="text-center">
                      <button type="button" aria-pressed={column.key} aria-label={`${column.target} is part of the key`} onClick={() => set(index, { key: !column.key })} className={`p-1 ${column.key ? 'text-amber-400' : 'text-gray-600 hover:text-gray-300'}`}>
                        <Key size={12} />
                      </button>
                    </td>
                  </>
                )}
                <td className="py-0.5 pr-2">
                  <select value={kind === 'column' ? `c:${column.source}` : kind === 'sequence' ? `s:${column.sequence}` : kind} aria-label={`Value of ${column.target}`} onChange={(event) => choose(index, event.target.value)} className={`${boxed} ${kind === 'none' ? 'text-gray-500' : 'text-gray-200'}`}>
                    <option value="none">{creates ? 'Not created' : detail?.numbered ? 'Numbered by the database' : 'Not filled'}</option>
                    <optgroup label="Other">
                      <option value="rule">Rule (if … then …)</option>
                      <option value="fixed">Fixed value</option>
                      <option value="sql">SQL expression</option>
                      <option value="lookup">Lookup in target</option>
                    </optgroup>
                    {(kind === 'sequence' || (sequences.length > 0 && (column.key || isNumberType(column.targetType)))) && (
                      <optgroup label="Next number of a target sequence">
                        {kind === 'sequence' && !sequences.includes(column.sequence!) && <option value={`s:${column.sequence}`}>{column.sequence}</option>}
                        {sequences.map((name) => (
                          <option key={name} value={`s:${name}`}>{name}</option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="Source columns">
                      {kind === 'column' && !known && <option value={`c:${column.source}`}>{column.source} (missing)</option>}
                      {plan.sourceColumns.map((item) => (
                        <option key={item.name} value={`c:${item.name}`}>{item.name}</option>
                      ))}
                    </optgroup>
                  </select>
                </td>
                <td className="pr-3">
                  <div className="flex items-center gap-1">
                    {kind === 'none' && !creates && (missing.has(column.target) ? <span className="px-1.5 text-red-400">needs a value</span> : <span className="px-1.5 text-gray-600">{detail?.numbered ? 'every row gets the next number' : detail?.hasDefault ? 'gets its default' : 'stays NULL'}</span>)}
                    {kind === 'sequence' && <span className="min-w-0 flex-1 truncate px-1.5 text-gray-500" title={`Numbers are taken from ${column.sequence} in the target. Copied again, the same rows get new numbers.`}>next number of the sequence</span>}
                    {kind === 'column' && <span className="min-w-0 flex-1 truncate px-1.5 font-mono text-[10px] text-gray-500">{column.sourceType}</span>}
                    {kind === 'fixed' && <input value={column.fixed!} aria-label={`Fixed value of ${column.target}`} placeholder="empty text" list={isFlagType(column.targetType) ? 'mapping-flags' : undefined} onChange={(event) => set(index, { fixed: event.target.value })} className={`${boxed} text-gray-200`} />}
                    {kind === 'sql' && <input value={column.expression!} aria-label={`Expression for ${column.target}`} placeholder="CURRENT_TIMESTAMP, T.A || T.B …" onChange={(event) => set(index, { expression: event.target.value })} className={`${boxed} font-mono text-gray-200`} title="SQL of the source database; its table is called T" />}
                    {kind === 'rule' && (
                      <button type="button" onClick={() => setRuleOf(index)} title={ruleText(column.rule!)} className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 text-left text-blue-300 hover:bg-white/5">
                        <Pencil size={11} className="shrink-0" /> <span className="truncate">{ruleText(column.rule!)}</span>
                      </button>
                    )}
                    {kind === 'lookup' && (
                      <button type="button" onClick={() => setLookupOf(index)} title={lookupText(column.lookup!)} className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 text-left text-blue-300 hover:bg-white/5">
                        <Pencil size={11} className="shrink-0" /> <span className="truncate">{lookupText(column.lookup!)}</span>
                      </button>
                    )}
                    {(kind === 'column' || kind === 'sql') && column.source && (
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
                    {creates && !plan.sourceColumns.some((item) => item.name === column.source) && (
                      <button type="button" aria-label={`Remove ${column.target}`} onClick={() => onChange(columns.filter((_, position) => position !== index))} className="ml-auto rounded p-1 text-gray-600 hover:text-red-400">
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
          {!creates &&
            plan.targetColumns.filter((column) => column.generated).map((column) => (
              <tr key={column.name} className="border-t border-(--c-252a33) text-gray-600">
                <td className="truncate py-1.5 pl-4">{column.name} <span className="font-mono text-[10px]">{column.dataType}</span></td>
                <td colSpan={2} className="px-1.5">computed by the database</td>
              </tr>
            ))}
        </tbody>
      </table>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-[11px]">
        {creates && (
          <button type="button" onClick={() => onChange([...columns, { source: null, expression: null, fixed: '', rule: null, sourceType: '', target: 'new_column', targetType: columns.find((column) => !column.key)?.targetType ?? columns[0]?.targetType ?? 'INTEGER', nullable: true, key: false, include: true }])} className="flex items-center gap-1.5 text-blue-400 hover:text-blue-300">
            <Plus size={12} /> Add a column
          </button>
        )}
        {!creates && canMatch && (
          <button type="button" onClick={() => onChange(columns.map((column) => (originOf(column) === 'none' && sameName(column) ? fromColumn(column, sameName(column)) : column)))} className="text-blue-400 hover:text-blue-300">
            Match the rest by name
          </button>
        )}
        {unused.length > 0 && <span className="text-gray-500">Not copied from the source: {unused.slice(0, 12).join(', ')}{unused.length > 12 ? ` and ${unused.length - 12} more` : ''}</span>}
      </div>
    </div>
  );
}

/** Sequences in the schema of the target; none for databases without them. */
function useSequences({ connectionId, schema }: SchemaRef): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    let cancelled = false;
    databasesApi.objects(connectionId, schema).then(
      ({ objects }) => !cancelled && setNames(objects.filter((object) => object.type === 'sequence').map((object) => object.name)),
      // The other origins can be used without them.
      () => !cancelled && setNames([]),
    );
    return () => {
      cancelled = true;
    };
  }, [connectionId, schema]);
  return names;
}
