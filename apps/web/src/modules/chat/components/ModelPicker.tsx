import type { AiModel, AiProviderId, AiSettings } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState } from 'react';

import { aiApi } from '../../../core/ai/api';
import { errorMessage } from '../../../core/api/client';
import { Check, ChevronDown, Loader2 } from '../../../core/icons';
import { modelLabel, providerLabel, usableProviders, type ChatModel } from '../lib/models';

interface ModelPickerProps {
  settings: AiSettings;
  value: ChatModel | null;
  onChange: (model: ChatModel) => void;
  onOpenSettings: () => void;
}

/** Lists already read from the providers. */
const known = new Map<AiProviderId, AiModel[]>();
/** Drawn at once; the search finds the others. */
const SHOWN = 200;

/** Provider and model of the next question. */
export default function ModelPicker({ settings, value, onChange, onOpenSettings }: ModelPickerProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = () => {
    setOpen(false);
    root.current?.querySelector('button')?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div
      ref={root}
      className="relative min-w-0"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        close();
      }}
    >
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        title="Provider and model"
        className="flex max-w-full items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white"
      >
        <span className="truncate">{value ? `${providerLabel(settings.providers, value.provider)} · ${modelLabel(settings.providers, value)}` : 'Choose a model'}</span>
        <ChevronDown size={12} className="shrink-0" />
      </button>
      {open && (
        <ModelList
          settings={settings}
          value={value}
          onChoose={(model) => {
            onChange(model);
            close();
          }}
          onOpenSettings={() => {
            setOpen(false);
            onOpenSettings();
          }}
        />
      )}
    </div>
  );
}

function ModelList({ settings, value, onChoose, onOpenSettings }: { settings: AiSettings; value: ChatModel | null; onChoose: (model: ChatModel) => void; onOpenSettings: () => void }) {
  const providers = usableProviders(settings);
  const [providerId, setProviderId] = useState(value?.provider ?? providers[0]?.id);
  const [search, setSearch] = useState('');
  const [loaded, setLoaded] = useState<{ provider: AiProviderId; models: AiModel[]; error: string | null } | null>(null);
  const provider = providers.find((item) => item.id === providerId) ?? null;
  const fixed = provider?.models.length ? provider.models : null;
  const { sendBodies, confirmSend } = settings;

  useEffect(() => {
    if (!providerId || fixed || known.has(providerId)) return;
    let live = true;
    aiApi.models({ provider: providerId, model: '', enabled: true, sendBodies, confirmSend }).then(
      (models) => {
        known.set(providerId, models);
        if (live) setLoaded({ provider: providerId, models, error: null });
      },
      (failure: unknown) => live && setLoaded({ provider: providerId, models: [], error: errorMessage(failure, 'The models could not be read.') }),
    );
    return () => {
      live = false;
    };
  }, [providerId, fixed, sendBodies, confirmSend]);

  const current = loaded?.provider === providerId ? loaded : null;
  const models = fixed ?? (providerId ? known.get(providerId) : undefined) ?? current?.models ?? null;
  const query = search.trim();
  const found = (models ?? []).filter((model) => `${model.id} ${model.label}`.toLowerCase().includes(query.toLowerCase()));
  const itemClass = 'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs outline-none hover:bg-(--c-252b36) focus-visible:bg-(--c-252b36)';
  // A name that is not listed can still be asked for (Ollama tags, dated versions).
  const typed = !fixed && query && !found.some((model) => model.id === query) ? query : null;

  return (
    <div
      role="dialog"
      aria-label="Choose a model"
      className="absolute bottom-full left-0 z-30 mb-1 flex max-h-[min(420px,60vh)] w-[320px] flex-col overflow-hidden rounded-lg border border-(--c-343a46) bg-(--c-1a1e27) shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
    >
      <div className="flex shrink-0 gap-1.5 border-b border-(--c-2b303b) p-2">
        <select
          value={providerId}
          onChange={(event) => {
            setProviderId(event.target.value as AiProviderId);
            setSearch('');
          }}
          aria-label="Provider"
          className="h-7 min-w-0 flex-1 rounded border border-(--c-343a46) bg-(--c-171b24) px-1.5 text-xs text-(--c-d5d8df) outline-none focus:border-blue-500"
        >
          {providers.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        {!fixed && (
          <input
            autoFocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !provider) return;
              const model = typed && !found.length ? typed : (found.find((item) => item.id === query) ?? found[0])?.id;
              if (model) onChoose({ provider: provider.id, model });
            }}
            placeholder="Find a model"
            aria-label="Find a model"
            spellCheck={false}
            className="h-7 min-w-0 flex-1 rounded border border-(--c-343a46) bg-(--c-171b24) px-2 text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500"
          />
        )}
      </div>
      <ul aria-label="Models" className="min-h-0 flex-1 overflow-auto py-1">
        {!models && <Loader2 size={14} className="mx-auto my-4 animate-spin text-(--c-626b7a)" />}
        {current?.error && <li className="px-3 py-2 text-xs text-red-300">{current.error}</li>}
        {provider &&
          found.slice(0, SHOWN).map((model) => {
            const chosen = value?.provider === provider.id && value.model === model.id;
            return (
              <li key={model.id}>
                <button type="button" aria-pressed={chosen} onClick={() => onChoose({ provider: provider.id, model: model.id })} className={`${itemClass} text-(--c-c4c9d2)`}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{model.label}</span>
                    {(model.hint || model.label !== model.id) && <span className="block truncate text-[10.5px] text-(--c-737d8d)">{model.hint || model.id}</span>}
                  </span>
                  {chosen && <Check size={13} className="shrink-0 text-blue-400" />}
                </button>
              </li>
            );
          })}
        {found.length > SHOWN && <li className="px-3 py-1.5 text-[11px] text-(--c-737d8d)">{found.length - SHOWN} more: type a part of the name.</li>}
        {provider && typed && models && (
          <li>
            <button type="button" onClick={() => onChoose({ provider: provider.id, model: typed })} className={`${itemClass} text-(--c-9ca3af)`}>
              <span className="truncate">Use "{typed}"</span>
            </button>
          </li>
        )}
      </ul>
      <button type="button" onClick={onOpenSettings} className="shrink-0 border-t border-(--c-2b303b) px-3 py-2 text-left text-[11.5px] text-(--c-9ca3af) hover:text-white">
        Set up another provider…
      </button>
    </div>
  );
}
