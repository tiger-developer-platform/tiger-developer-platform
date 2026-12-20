import type { ReactNode } from 'react';

interface SubTabsProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  items: Array<{ id: T; label: string; badge?: number | string | null; disabled?: boolean }>;
  label: string;
  actions?: ReactNode;
}

/** Small tab row inside a panel (Params / Headers / Body…). */
export default function SubTabs<T extends string>({ value, onChange, items, label, actions }: SubTabsProps<T>) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1 border-b border-(--c-252a33) px-3">
      <div role="tablist" aria-label={label} className="flex items-center gap-1">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={value === item.id}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={`relative px-2.5 py-2 text-xs transition disabled:opacity-40 ${
              value === item.id ? 'text-white' : 'text-(--c-858d9b) hover:text-(--c-d5d8df)'
            }`}
          >
            {item.label}
            {item.badge !== undefined && item.badge !== null && item.badge !== 0 && (
              <span className="ml-1.5 rounded bg-(--c-252a34) px-1 text-[10px] text-(--c-9ca3af)">{item.badge}</span>
            )}
            {value === item.id && <span aria-hidden className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-blue-500" />}
          </button>
        ))}
      </div>
      <div className="ml-auto flex items-center gap-1">{actions}</div>
    </div>
  );
}
