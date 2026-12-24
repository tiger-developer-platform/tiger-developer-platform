import { useState } from 'react';
import type { HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import { Lock, Trash2 } from '../../../core/icons';
import { GENERATED_VARIABLES } from '@tiger-developer-platform/http-engine/generated';
import { newId } from '@tiger-developer-platform/http-engine/request';

const emptyVariable = (): HttpEnvironmentVariable => ({ id: newId(), name: '', value: '', enabled: true, secret: false });

const cellClass =
  'w-full min-w-0 bg-transparent px-2.5 py-1.5 font-mono text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563) focus:bg-(--c-171b24)';

interface VariablesTableProps {
  variables: HttpEnvironmentVariable[];
  onChange: (variables: HttpEnvironmentVariable[]) => void;
}

/** {{variables}} of an environment or collection: enabled, name, value and secret (OS credential store). */
export default function VariablesTable({ variables, onChange }: VariablesTableProps) {
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  // The last row is always empty: typing in it adds a variable (same id, so the input keeps the focus).
  const [blank, setBlank] = useState(emptyVariable);
  const rows = [...variables, blank];

  const update = (id: string, patch: Partial<HttpEnvironmentVariable>) =>
    onChange(variables.map((variable) => (variable.id === id ? { ...variable, ...patch } : variable)));
  const change = (variable: HttpEnvironmentVariable, patch: Partial<HttpEnvironmentVariable>) => {
    if (variable.id !== blank.id) {
      update(variable.id, patch);
      return;
    }
    onChange([...variables, { ...blank, ...patch }]);
    setBlank(emptyVariable());
  };

  return (
    <>
      <table className="w-full table-fixed border-collapse text-xs" aria-label="Variables">
        <thead>
          <tr className="text-left text-[10.5px] uppercase tracking-wide text-(--c-626b7a)">
            <th className="w-8" />
            <th className="w-[34%] px-2.5 py-1.5 font-semibold">Variable</th>
            <th className="px-2.5 py-1.5 font-semibold">Value</th>
            <th className="w-[74px] px-1 py-1.5 text-center font-semibold">Secret</th>
            <th className="w-8" />
          </tr>
        </thead>
        <tbody>
          {rows.map((variable, index) => {
            const isLast = index === rows.length - 1;
            const hidden = variable.secret && !revealed.has(variable.id);
            return (
              <tr key={variable.id} className="group border-t border-(--c-252a33)">
                <td className="text-center">
                  {!isLast && (
                    <input
                      type="checkbox"
                      checked={variable.enabled}
                      aria-label={`Use ${variable.name || 'variable'}`}
                      onChange={(event) => update(variable.id, { enabled: event.target.checked })}
                      className="accent-blue-500"
                    />
                  )}
                </td>
                <td className="border-l border-(--c-252a33)">
                  <input
                    value={variable.name}
                    placeholder="name"
                    aria-label="Variable name"
                    onChange={(event) => change(variable, { name: event.target.value.replace(/[{}\r\n]/g, '') })}
                    className={`${cellClass} ${variable.enabled ? '' : 'opacity-50'}`}
                  />
                </td>
                <td className="border-l border-(--c-252a33)">
                  <input
                    value={variable.value}
                    type={hidden ? 'password' : 'text'}
                    placeholder="value"
                    aria-label="Variable value"
                    autoComplete="off"
                    onFocus={() => variable.secret && setRevealed((current) => new Set(current).add(variable.id))}
                    onBlur={() =>
                      setRevealed((current) => {
                        const next = new Set(current);
                        next.delete(variable.id);
                        return next;
                      })
                    }
                    onChange={(event) => change(variable, { value: event.target.value })}
                    className={`${cellClass} ${variable.enabled ? '' : 'opacity-50'}`}
                  />
                </td>
                <td className="text-center">
                  {!isLast && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={variable.secret}
                      aria-label={`Keep ${variable.name || 'variable'} in the OS credential store`}
                      title={variable.secret ? 'Secret: kept in the OS credential store' : 'Make secret'}
                      onClick={() => update(variable.id, { secret: !variable.secret })}
                      className={`rounded p-1 ${variable.secret ? 'text-amber-400' : 'text-(--c-4b5563) hover:text-(--c-9ca3af)'}`}
                    >
                      <Lock size={13} />
                    </button>
                  )}
                </td>
                <td className="text-center">
                  {!isLast && (
                    <button
                      type="button"
                      aria-label={`Remove ${variable.name || 'variable'}`}
                      title="Remove"
                      onClick={() =>
                        onChange(variables.filter((item) => item.id !== variable.id))
                      }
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
      <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
        Secret values (<Lock size={10} className="inline text-amber-400" />) are kept in the OS credential store and are
        hidden here until you click them. Use them for tokens and passwords instead of writing these into requests.
      </p>
      <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
        Built in, with a new value on each use:{' '}
        {GENERATED_VARIABLES.map((variable, index) => (
          <span key={variable.name}>
            {index > 0 && ', '}
            <span className="font-mono text-(--c-858d9b)" title={variable.description}>{`{{${variable.name}}}`}</span>
          </span>
        ))}
        , and Postman&apos;s other names such as <span className="font-mono text-(--c-858d9b)">{'{{$randomEmail}}'}</span>.
      </p>
    </>
  );
}
