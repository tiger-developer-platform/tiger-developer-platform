import type { ProgramField } from '@tiger-developer-platform/contracts';

import { Plus, Trash2 } from '../../../core/icons';
import { isArrayField, pathText, valueAt, withValue, type ValuePath, type Values } from '../lib/programCall';

interface ProgramFieldsProps {
  fields: ProgramField[];
  values: Values;
  onChange: (values: Values) => void;
  /** What is wrong, by place ("lines[2].amount"). */
  errors: Map<string, string>;
  path?: ValuePath;
}

/** Inputs for the parameters a program reads; structures and arrays are nested. */
export default function ProgramFields({ fields, values, onChange, errors, path = [] }: ProgramFieldsProps) {
  const shared = { values, onChange, errors };
  return (
    <div className="flex flex-col gap-2">
      {fields
        .filter((field) => field.input)
        .map((field) => {
          const at = [...path, field.name];
          return isArrayField(field) ? <ArrayField key={field.name} field={field} at={at} {...shared} /> : <OneField key={field.name} field={field} at={at} title={field.name} {...shared} />;
        })}
    </div>
  );
}

type FieldProps = Omit<ProgramFieldsProps, 'fields' | 'path'> & { field: ProgramField; at: ValuePath };

function OneField({ field, at, title, values, onChange, errors }: FieldProps & { title: string }) {
  if (field.type === 'struct') {
    return (
      <fieldset className="rounded border border-(--c-292d36) px-3 pb-3 pt-1">
        <legend className="px-1 text-gray-400">{title}</legend>
        <ProgramFields fields={field.children ?? []} values={values} onChange={onChange} errors={errors} path={at} />
      </fieldset>
    );
  }
  const entered = valueAt(values, at);
  const name = pathText(at);
  const error = errors.get(name);
  const empty = field.init ?? (['char', 'date', 'time', 'timestamp'].includes(field.type) ? 'blank' : '0');
  return (
    <label className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
      <span className="min-w-0">
        <span className="block truncate text-(--c-e5e7eb)" title={title}>{title}</span>
        <span className="block text-[10.5px] text-gray-500">{field.label}</span>
      </span>
      <input
        value={typeof entered === 'string' ? entered : ''}
        onChange={(event) => onChange(withValue(values, at, event.target.value))}
        placeholder={empty}
        aria-label={name}
        aria-invalid={Boolean(error)}
        spellCheck={false}
        className={`h-7 min-w-0 rounded border bg-(--c-111318) px-2 font-mono outline-none placeholder:text-gray-600 focus:border-blue-500 ${error ? 'border-red-500' : 'border-(--c-343946)'}`}
      />
      {error && <span className="col-start-2 text-red-400">{error}</span>}
    </label>
  );
}

function ArrayField({ field, at, values, onChange, errors }: FieldProps) {
  const entered = valueAt(values, at);
  const items = Array.isArray(entered) ? (entered as unknown[]) : [];
  const full = field.count !== null && items.length >= field.count;
  const error = errors.get(pathText(at));
  const set = (next: unknown[]) => onChange(withValue(values, at, next));
  return (
    <fieldset className="flex flex-col gap-2 rounded border border-(--c-292d36) px-3 pb-3 pt-1">
      <legend className="px-1 text-gray-400">
        {field.name} <span className="text-gray-600">({field.count !== null ? `up to ${field.count.toLocaleString()}` : `as many as ${field.countFrom}`})</span>
      </legend>
      {items.map((_, index) => (
        <div key={index} className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <OneField field={field} at={[...at, index]} title={`${index + 1}`} values={values} onChange={onChange} errors={errors} />
          </div>
          <button type="button" title={`Remove entry ${index + 1}`} aria-label={`Remove entry ${index + 1}`} onClick={() => set(items.filter((__, other) => other !== index))} className="mt-1.5 text-gray-500 hover:text-red-400">
            <Trash2 size={13} />
          </button>
        </div>
      ))}
      {error && <span className="text-red-400">{error}</span>}
      <button type="button" disabled={full} onClick={() => set([...items, field.type === 'struct' ? {} : ''])} className="flex items-center gap-1 self-start text-gray-400 hover:text-white disabled:opacity-40">
        <Plus size={12} /> Add entry
      </button>
      {items.length === 0 && <span className="text-gray-600">Without entries, zeros and blanks are sent.</span>}
    </fieldset>
  );
}
