import { useState } from 'react';
import type { AiModel } from '@tiger-developer-platform/contracts';

import { inputClass, labelClass, secondaryButtonClass } from '../components/Modal';
import { hintClass } from '../components/settingsControls';

interface ModelFieldProps {
  value: string;
  /** Fixed choice of the provider; empty: the models are read from it. */
  choices: AiModel[];
  models: AiModel[] | null;
  loading: boolean;
  canLoad: boolean;
  /** What to do first when the models cannot be read yet. */
  hint: string;
  onLoad: () => void;
  onChange: (model: string) => void;
}

/** Picks a model: from a short fixed list, or by typing or choosing from the provider's own list. */
export default function ModelField({ value, choices, models, loading, canLoad, hint, onLoad, onChange }: ModelFieldProps) {
  const [open, setOpen] = useState(false);
  if (choices.length) {
    return (
      <div>
        <label className={labelClass} htmlFor="ai-model">
          Model
        </label>
        <select id="ai-model" value={value} onChange={(event) => onChange(event.target.value)} className={inputClass}>
          {choices.map((model) => (
            <option key={model.id} value={model.id}>
              {model.label}: {model.hint}
            </option>
          ))}
        </select>
      </div>
    );
  }

  const search = value.trim().toLowerCase();
  // A chosen model is no search: the whole list stays in view.
  const shown = (models ?? []).filter(
    (model) => !search || models!.some((item) => item.id === value) || `${model.id} ${model.label}`.toLowerCase().includes(search),
  );
  return (
    <div>
      <label className={labelClass} htmlFor="ai-model">
        Model
      </label>
      <div className="flex gap-2">
        <input
          id="ai-model"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Type a name, or choose from the list"
          spellCheck={false}
          autoComplete="off"
          className={`${inputClass} font-mono`}
        />
        <button
          type="button"
          disabled={!canLoad}
          aria-expanded={open && models !== null}
          onClick={() => {
            setOpen(!open || !models);
            if (!models) onLoad();
          }}
          className={`${secondaryButtonClass} shrink-0 disabled:opacity-50`}
        >
          {loading ? 'Loading…' : open && models ? 'Hide models' : 'Show models'}
        </button>
      </div>
      {open && models && (
        <ul aria-label="Models" className="mt-2 max-h-44 overflow-auto rounded border border-(--c-2b303b) bg-(--c-111318) py-1 text-xs">
          {shown.map((model) => (
            <li key={model.id}>
              <button
                type="button"
                aria-pressed={model.id === value}
                onClick={() => {
                  onChange(model.id);
                  setOpen(false);
                }}
                className={`flex w-full items-baseline gap-2 px-3 py-1 text-left hover:bg-(--c-252b36) ${model.id === value ? 'text-blue-400' : 'text-(--c-c4c9d2)'}`}
              >
                <span className="truncate font-mono">{model.id}</span>
                {model.label !== model.id && <span className="truncate text-[11px] text-(--c-737d8d)">{model.label}</span>}
              </button>
            </li>
          ))}
          {!shown.length && <li className="px-3 py-1 text-(--c-737d8d)">{models.length ? 'No model has this in its name.' : 'The provider lists no models.'}</li>}
        </ul>
      )}
      <p className={hintClass}>{canLoad ? 'Newer and larger models find the cause more often.' : hint}</p>
    </div>
  );
}
