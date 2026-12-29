import { useState } from 'react';
import type { MigrationCondition, MigrationRule, MigrationRuleValue } from '@tiger-developer-platform/contracts';

import Modal from '../../../../core/components/Modal';
import { ListChecks, Plus, Trash2, X } from '../../../../core/icons';
import { isFlagType, isTextType, OPERATORS, ruleProblem } from '../../lib/migration';

type SourceColumns = Array<{ name: string; dataType: string }>;

const field = 'h-7 min-w-0 rounded-md border border-(--c-303541) bg-(--c-14171d) px-2 text-xs text-gray-200 outline-none focus:border-blue-500';
const linkClass = 'flex items-center gap-1 text-[11px] text-blue-400 hover:text-blue-300';

/** "If … then …, otherwise …" for the value of one target column, without SQL. */
export default function RuleDialog({ target, targetType, rule, columns, first, onSave, onClose }: { target: string; targetType: string; rule: MigrationRule | null; columns: SourceColumns; /** Column a new condition begins with. */ first: string | null; onSave: (rule: MigrationRule) => void; onClose: () => void }) {
  const flag = isFlagType(targetType);
  const newCondition = (): MigrationCondition => {
    const column = columns.find((item) => item.name === first) ?? columns[0];
    return { column: column?.name ?? '', columnType: column?.dataType ?? '', operator: 'eq', value: '', to: '' };
  };
  const newCase = (value = ''): MigrationRule['cases'][number] => ({ match: 'all', conditions: [newCondition()], value: { kind: 'value', value, columnType: '' } });
  const [draft, setDraft] = useState<MigrationRule>(() => rule ?? { cases: [newCase(flag ? 'true' : '')], otherwise: flag ? { kind: 'value', value: 'false', columnType: '' } : { kind: 'null', value: '', columnType: '' } });
  const problem = ruleProblem(draft);
  const setCase = (index: number, patch: Partial<MigrationRule['cases'][number]>) => setDraft({ ...draft, cases: draft.cases.map((item, position) => (position === index ? { ...item, ...patch } : item)) });

  return (
    <Modal
      title={`Value of ${target}`}
      subtitle={`${targetType} · the first case that holds gives the value`}
      icon={<ListChecks size={16} />}
      onClose={onClose}
      widthClass="max-w-[760px]"
      footer={
        <>
          <span className="mr-auto self-center text-[11px] text-amber-400">{problem}</span>
          <button type="button" onClick={onClose} className="rounded-md px-3 py-1.5 text-xs text-gray-300 hover:bg-white/5">Cancel</button>
          <button type="button" disabled={problem !== null} onClick={() => onSave(draft)} className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-medium text-[white] hover:bg-blue-500 disabled:opacity-50">Use rule</button>
        </>
      }
    >
      <div className="min-h-0 space-y-3 overflow-y-auto p-4 text-xs">
        <datalist id="rule-flags">
          <option value="true" />
          <option value="false" />
        </datalist>
        {draft.cases.map((item, index) => (
          <section key={index} aria-label={`Case ${index + 1}`} className="space-y-2 rounded-lg border border-(--c-303541) p-3">
            {item.conditions.map((condition, position) => (
              <div key={position} className="flex items-center gap-2">
                {position === 0 ? (
                  <span className="w-14 shrink-0 text-right text-gray-500">if</span>
                ) : (
                  <select value={item.match} aria-label="How conditions are joined" onChange={(event) => setCase(index, { match: event.target.value as 'all' | 'any' })} className={`${field} w-14 shrink-0 px-1`}>
                    <option value="all">and</option>
                    <option value="any">or</option>
                  </select>
                )}
                <Condition
                  condition={condition}
                  columns={columns}
                  onChange={(next) => setCase(index, { conditions: item.conditions.map((other, at) => (at === position ? next : other)) })}
                />
                {item.conditions.length > 1 && (
                  <button type="button" aria-label="Remove the condition" onClick={() => setCase(index, { conditions: item.conditions.filter((_, at) => at !== position) })} className="text-gray-500 hover:text-white">
                    <X size={12} />
                  </button>
                )}
              </div>
            ))}
            <div className="flex items-center gap-2">
              <span className="w-14 shrink-0 text-right text-gray-500">then</span>
              <Value value={item.value} columns={columns} flag={flag} label={`Value of case ${index + 1}`} onChange={(value) => setCase(index, { value })} />
              <button type="button" onClick={() => setCase(index, { conditions: [...item.conditions, newCondition()] })} className={`${linkClass} ml-auto`}>
                <Plus size={11} /> Condition
              </button>
              {draft.cases.length > 1 && (
                <button type="button" aria-label={`Remove case ${index + 1}`} onClick={() => setDraft({ ...draft, cases: draft.cases.filter((_, at) => at !== index) })} className="p-1 text-gray-500 hover:text-red-400">
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </section>
        ))}
        <button type="button" onClick={() => setDraft({ ...draft, cases: [...draft.cases, newCase()] })} className={linkClass}>
          <Plus size={12} /> Another case
        </button>
        <div className="flex items-center gap-2 rounded-lg border border-(--c-303541) p-3">
          <span className="w-14 shrink-0 text-right text-gray-500">otherwise</span>
          <Value value={draft.otherwise} columns={columns} flag={flag} label="Value otherwise" onChange={(otherwise) => setDraft({ ...draft, otherwise })} />
        </div>
        {flag && <p className="text-[11px] text-gray-500">true and false are written the way the column holds them: 1 and 0 in a number, Y and N in a one-letter text.</p>}
      </div>
    </Modal>
  );
}

function ColumnSelect({ value, columns, label, onChange }: { value: string; columns: SourceColumns; label: string; onChange: (column: { name: string; dataType: string }) => void }) {
  return (
    <select value={value} aria-label={label} onChange={(event) => onChange(columns.find((item) => item.name === event.target.value)!)} className={`${field} w-44 shrink-0`}>
      {!columns.some((item) => item.name === value) && <option value={value}>{value ? `${value} (missing)` : 'Column…'}</option>}
      {columns.map((item) => (
        <option key={item.name} value={item.name}>{item.name}</option>
      ))}
    </select>
  );
}

function Condition({ condition, columns, onChange }: { condition: MigrationCondition; columns: SourceColumns; onChange: (condition: MigrationCondition) => void }) {
  const { operator } = condition;
  const text = isTextType(condition.columnType);
  const list = operator === 'in' || operator === 'notIn';
  return (
    <>
      <ColumnSelect
        label="Column"
        value={condition.column}
        columns={columns}
        onChange={({ name, dataType }) => onChange({ ...condition, column: name, columnType: dataType, operator: !isTextType(dataType) && OPERATORS.find((item) => item.id === operator)!.text ? 'eq' : operator })}
      />
      <select value={operator} aria-label="Comparison" onChange={(event) => onChange({ ...condition, operator: event.target.value as MigrationCondition['operator'] })} className={`${field} w-28 shrink-0`}>
        {OPERATORS.filter((item) => text || !item.text).map(({ id, label }) => (
          <option key={id} value={id}>{label}</option>
        ))}
      </select>
      {operator !== 'empty' && operator !== 'notEmpty' ? (
        <input value={condition.value} aria-label="Compared value" placeholder={list ? 'A, B, C' : condition.columnType} onChange={(event) => onChange({ ...condition, value: event.target.value })} className={`${field} flex-1`} />
      ) : (
        <span className="flex-1" />
      )}
      {operator === 'between' && (
        <>
          <span className="text-gray-500">and</span>
          <input value={condition.to} aria-label="Upper limit" onChange={(event) => onChange({ ...condition, to: event.target.value })} className={`${field} flex-1`} />
        </>
      )}
    </>
  );
}

function Value({ value, columns, flag, label, onChange }: { value: MigrationRuleValue; columns: SourceColumns; flag: boolean; label: string; onChange: (value: MigrationRuleValue) => void }) {
  return (
    <>
      <select value={value.kind} aria-label={`${label}: kind`} onChange={(event) => onChange({ kind: event.target.value as MigrationRuleValue['kind'], value: '', columnType: '' })} className={`${field} w-24 shrink-0`}>
        <option value="value">value</option>
        <option value="column">column</option>
        <option value="null">NULL</option>
      </select>
      {value.kind === 'value' && <input value={value.value} aria-label={label} list={flag ? 'rule-flags' : undefined} placeholder="empty text" onChange={(event) => onChange({ ...value, value: event.target.value })} className={`${field} w-56`} />}
      {value.kind === 'column' && <ColumnSelect label={label} value={value.value} columns={columns} onChange={({ name, dataType }) => onChange({ kind: 'column', value: name, columnType: dataType })} />}
    </>
  );
}
