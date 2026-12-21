import { NumberField, Toggle } from '../../../core/components/settingsControls';
import { MAX_DELAY_MS } from '@tiger-developer-platform/http-engine/scenario';
import { CONDITION_LABELS, MAX_ATTEMPTS, UNARY_CONDITIONS, type ConditionOperator, type StepCondition, type StepRetry } from '@tiger-developer-platform/http-engine/scenario-flow';

const fieldClass =
  'h-7 min-w-0 rounded-md border border-(--c-343a46) bg-(--c-171b24) px-2 text-xs text-(--c-e5e7eb) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500';

interface StepFlowEditorProps {
  id: string;
  condition: StepCondition | null;
  retry: StepRetry;
  onChange: (patch: { condition?: StepCondition | null; retry?: StepRetry }) => void;
}

/** When a step runs, and how often it is tried. */
export default function StepFlowEditor({ id, condition, retry, onChange }: StepFlowEditorProps) {
  return (
    <section className="space-y-3 px-4 pb-5">
      <h3 className="text-xs font-semibold text-(--c-d1d5db)">Flow</h3>
      <div>
        <Toggle
          label="Run only when"
          hint="Otherwise the step is skipped. The test reads the values of the run: environment, scenario, data row and values saved by earlier steps."
          checked={condition !== null}
          onChange={(on) => onChange({ condition: on ? { variable: '', operator: 'isSet', value: '' } : null })}
        />
        {condition && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-(--c-626b7a)">{'{{'}</span>
            <input
              aria-label="Variable"
              value={condition.variable}
              placeholder="userId"
              onChange={(event) => onChange({ condition: { ...condition, variable: event.target.value } })}
              className={`${fieldClass} w-36 font-mono`}
            />
            <span className="-ml-1 font-mono text-xs text-(--c-626b7a)">{'}}'}</span>
            <select
              aria-label="Test"
              value={condition.operator}
              onChange={(event) => onChange({ condition: { ...condition, operator: event.target.value as ConditionOperator } })}
              className={`${fieldClass} cursor-pointer [&>option]:bg-(--c-171b24)`}
            >
              {(Object.keys(CONDITION_LABELS) as ConditionOperator[]).map((operator) => (
                <option key={operator} value={operator}>
                  {CONDITION_LABELS[operator]}
                </option>
              ))}
            </select>
            {!UNARY_CONDITIONS.includes(condition.operator) && (
              <input
                aria-label="Value"
                value={condition.value}
                placeholder="Value or {{variable}}"
                onChange={(event) => onChange({ condition: { ...condition, value: event.target.value } })}
                className={`${fieldClass} w-44 font-mono`}
              />
            )}
          </div>
        )}
      </div>
      <div>
        <Toggle
          label="Retry until the checks pass"
          hint="For results that appear later, such as a row a background job writes. Values are saved from the last try."
          checked={retry.attempts > 1}
          onChange={(on) => onChange({ retry: { ...retry, attempts: on ? 5 : 1 } })}
        />
        {retry.attempts > 1 && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-(--c-9ca3af)">
            <label htmlFor={`attempts-${id}`}>Up to</label>
            <NumberField id={`attempts-${id}`} value={retry.attempts} onChange={(attempts) => onChange({ retry: { ...retry, attempts } })} min={2} max={MAX_ATTEMPTS} className="w-20" />
            <label htmlFor={`interval-${id}`}>tries,</label>
            <NumberField
              id={`interval-${id}`}
              value={retry.intervalMs}
              onChange={(intervalMs) => onChange({ retry: { ...retry, intervalMs } })}
              min={0}
              max={MAX_DELAY_MS}
              suffix="ms"
            />
            <span>apart</span>
          </div>
        )}
      </div>
    </section>
  );
}
