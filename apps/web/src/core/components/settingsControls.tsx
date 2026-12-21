import { useRef, useState, type KeyboardEvent } from 'react';

import { inputClass } from './Modal';

/** Hint under a setting. */
export const hintClass = 'mt-1.5 text-[11px] text-(--c-737d8d)';
/** Title of a settings page. */
export const sectionTitleClass = 'text-sm font-semibold text-(--c-e5e7eb)';

// Controls shared by the shell's and the modules' settings pages.

/** Number input that allows empty/partial values while typing; reports valid values. */
export function NumberField({
  id,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  className = 'w-24',
}: {
  id?: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  className?: string;
}) {
  const [text, setText] = useState(String(value));
  const [lastValue, setLastValue] = useState(value);

  // Update the input when the value changes externally (e.g. restore defaults).
  if (value !== lastValue) {
    setLastValue(value);
    setText(String(value));
  }

  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const parsed = Number(event.target.value);
          if (event.target.value !== '' && Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            setLastValue(parsed);
            onChange(parsed);
          }
        }}
        onBlur={() => setText(String(value))}
        className={`${inputClass} ${className}`}
      />
      {suffix && <span className="text-xs text-(--c-737d8d)">{suffix}</span>}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 py-1">
      <span>
        <span className="block text-sm text-(--c-d5d8df)">{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] text-(--c-737d8d)">{hint}</span>}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer sr-only"
        />
        <span className="h-5 w-9 rounded-full bg-(--c-343a46) transition peer-checked:bg-blue-600 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500/60" />
        <span className="absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-[white] transition peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
  compact = false,
}: {
  /** Null when no option matches (e.g. custom values). */
  value: T | null;
  options: Array<[T, string]>;
  onChange: (value: T) => void;
  label: string;
  /** Small buttons sized to their labels (toolbars, panels). */
  compact?: boolean;
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = options.findIndex(([optionValue]) => optionValue === value);

  /** Arrow keys, Home and End move the choice, as in a native radio group. */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const target =
      event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : step ? (Math.max(0, selected) + step + options.length) % options.length : null;
    if (target === null) return;
    event.preventDefault();
    onChange(options[target][0]);
    buttons.current[target]?.focus();
  };

  if (compact) {
    // One track with the chosen option raised on it.
    return (
      <div
        role="radiogroup"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-md border border-(--c-2b303b) bg-(--c-14171d) p-0.5"
      >
        {options.map(([optionValue, optionLabel], index) => {
          const active = value === optionValue;
          return (
            <button
              key={String(optionValue)}
              ref={(element) => {
                buttons.current[index] = element;
              }}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active || (selected === -1 && index === 0) ? 0 : -1}
              onClick={() => onChange(optionValue)}
              className={`h-6 whitespace-nowrap rounded px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-blue-500/60 ${
                active
                  ? 'bg-(--c-2b303b) text-(--c-e5e7eb) shadow-[0_1px_2px_rgba(0,0,0,0.35)]'
                  : 'text-(--c-858d9b) hover:bg-(--c-1c2029) hover:text-(--c-d5d8df)'
              }`}
            >
              {optionLabel}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className="grid gap-2"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
    >
      {options.map(([optionValue, optionLabel], index) => (
        <button
          key={String(optionValue)}
          ref={(element) => {
            buttons.current[index] = element;
          }}
          type="button"
          role="radio"
          aria-checked={value === optionValue}
          tabIndex={value === optionValue || (selected === -1 && index === 0) ? 0 : -1}
          onClick={() => onChange(optionValue)}
          className={`rounded-md border px-3 py-2 text-sm transition ${
            value === optionValue
              ? 'border-blue-500 bg-blue-500/10 text-blue-400'
              : 'border-(--c-343a46) bg-(--c-171b24) text-gray-400 hover:border-(--c-596273)'
          }`}
        >
          {optionLabel}
        </button>
      ))}
    </div>
  );
}
