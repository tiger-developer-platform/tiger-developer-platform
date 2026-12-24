import { useEffect, useLayoutEffect, useMemo, useRef, useState, type InputHTMLAttributes, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';

import { generatedVariable } from '@tiger-developer-platform/http-engine/generated';

import { ExternalLink, Loader2, Lock } from '../../../core/icons';
import { variableAt, variableSpans, type VariableOrigin, type VariableSource } from '../lib/variable-sources';

interface VariableUrlFieldProps {
  /** Props of the address input; `value` is required. */
  inputProps: InputHTMLAttributes<HTMLInputElement> & { value: string };
  /** The address with its variables filled in. */
  resolvedUrl: string;
  sources: Record<string, VariableSource>;
  /** Names the request's pre-request scripts set. */
  scriptVariables: ReadonlySet<string>;
  /** Name of the active environment (null: none selected). */
  environmentName: string | null;
  /** Name of the request's collection (null: not saved in one). */
  collectionName: string | null;
  /** Saves a value into the environment or the collection; false when it failed. */
  onSaveVariable: (origin: VariableOrigin, name: string, value: string) => Promise<boolean>;
  /** Opens the environment or the collection variables. */
  onOpenOrigin: (origin: VariableOrigin) => void;
}

interface Shown {
  name: string;
  left: number;
  top: number;
}

const OPEN_DELAY = 250;
const CLOSE_DELAY = 200;
const POPOVER_WIDTH = 340;

/**
 * The address input with its {{variables}} marked. Hovering one shows its
 * value and where it comes from, and lets it be changed in place.
 */
export default function VariableUrlField({
  inputProps,
  resolvedUrl,
  sources,
  scriptVariables,
  environmentName,
  collectionName,
  onSaveVariable,
  onOpenOrigin,
}: VariableUrlFieldProps) {
  const { value } = inputProps;
  const inputRef = useRef<HTMLInputElement>(null);
  const canvas = useRef<CanvasRenderingContext2D | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [scroll, setScroll] = useState(0);
  const [shown, setShown] = useState<Shown | null>(null);
  /** Set once the popover is used: it then stays until dismissed. */
  const [pinned, setPinned] = useState(false);
  const spans = useMemo(() => variableSpans(value), [value]);

  const syncScroll = () => setScroll(inputRef.current?.scrollLeft ?? 0);
  useLayoutEffect(syncScroll, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const close = () => {
    window.clearTimeout(timer.current);
    setShown(null);
    setPinned(false);
  };

  const later = (action: () => void, delay: number) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(action, delay);
  };

  /** Width of one character of the (monospaced) address font. */
  const charWidth = (input: HTMLInputElement) => {
    canvas.current ??= document.createElement('canvas').getContext('2d');
    if (!canvas.current) return 0;
    canvas.current.font = getComputedStyle(input).font;
    return canvas.current.measureText('0').width;
  };

  const onMouseMove = (event: MouseEvent<HTMLInputElement>) => {
    const input = inputRef.current;
    if (!input || spans.length === 0 || pinned) return;
    const width = charWidth(input);
    const rect = input.getBoundingClientRect();
    const padding = parseFloat(getComputedStyle(input).paddingLeft) || 0;
    const x = event.clientX - rect.left - padding + input.scrollLeft;
    const span = width > 0 && x >= 0 ? variableAt(value, Math.floor(x / width)) : null;
    if (!span) {
      if (shown) later(close, CLOSE_DELAY);
      else window.clearTimeout(timer.current);
      return;
    }
    if (shown?.name === span.name) {
      window.clearTimeout(timer.current);
      return;
    }
    const left = rect.left + padding + span.start * width - input.scrollLeft;
    later(
      () =>
        setShown({
          name: span.name,
          left: Math.max(8, Math.min(left - 12, window.innerWidth - POPOVER_WIDTH - 8)),
          top: rect.bottom + 6,
        }),
      shown ? 0 : OPEN_DELAY,
    );
  };

  // A variable that went away (the address was edited) has nothing to show.
  const popover = shown && spans.some((span) => span.name === shown.name) ? shown : null;

  const markClass = (name: string) => (sources[name] || scriptVariables.has(name) || generatedVariable(name) ? 'bg-blue-500/20 ring-1 ring-blue-500/30' : 'bg-amber-500/20 ring-1 ring-amber-500/40');

  return (
    <div className="relative h-8 min-w-0 flex-1">
      {/* Marks behind the input's own text, scrolled along with it. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre px-3 font-mono text-[13px] leading-8 text-transparent">
        <div style={{ transform: `translateX(${-scroll}px)` }}>
          {spans.length === 0
            ? value
            : spans.map((span, index) => (
                <span key={span.start}>
                  {value.slice(index === 0 ? 0 : spans[index - 1].end, span.start)}
                  <span className={`rounded-[3px] ${markClass(span.name)}`}>{value.slice(span.start, span.end)}</span>
                  {index === spans.length - 1 && value.slice(span.end)}
                </span>
              ))}
        </div>
      </div>
      <input
        {...inputProps}
        ref={inputRef}
        onScroll={syncScroll}
        onSelect={syncScroll}
        onKeyUp={syncScroll}
        onMouseMove={onMouseMove}
        onMouseLeave={() => {
          if (shown && !pinned) later(close, CLOSE_DELAY);
          else if (!shown) window.clearTimeout(timer.current);
        }}
        className={`relative h-8 w-full bg-transparent px-3 font-mono text-[13px] text-(--c-e5e7eb) outline-none placeholder:text-(--c-4b5563) ${inputProps.className ?? ''}`}
      />
      {popover &&
        createPortal(
          <VariablePopover
            key={popover.name}
            name={popover.name}
            source={sources[popover.name]}
            scripted={scriptVariables.has(popover.name)}
            resolvedUrl={resolvedUrl}
            environmentName={environmentName}
            collectionName={collectionName}
            style={{ left: popover.left, top: popover.top, width: POPOVER_WIDTH }}
            onEnter={() => window.clearTimeout(timer.current)}
            onLeave={() => {
              if (!pinned) later(close, CLOSE_DELAY);
            }}
            onPin={() => setPinned(true)}
            onClose={(refocus) => {
              close();
              if (refocus) inputRef.current?.focus();
            }}
            onSave={onSaveVariable}
            onOpenOrigin={(origin) => {
              close();
              onOpenOrigin(origin);
            }}
          />,
          document.body,
        )}
    </div>
  );
}

interface VariablePopoverProps {
  name: string;
  source: VariableSource | undefined;
  /** A pre-request script sets it. */
  scripted: boolean;
  resolvedUrl: string;
  environmentName: string | null;
  collectionName: string | null;
  style: React.CSSProperties;
  onEnter: () => void;
  onLeave: () => void;
  onPin: () => void;
  onClose: (refocus: boolean) => void;
  onSave: (origin: VariableOrigin, name: string, value: string) => Promise<boolean>;
  onOpenOrigin: (origin: VariableOrigin) => void;
}

function VariablePopover({
  name,
  source,
  scripted,
  resolvedUrl,
  environmentName,
  collectionName,
  style,
  onEnter,
  onLeave,
  onPin,
  onClose,
  onSave,
  onOpenOrigin,
}: VariablePopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(source?.value ?? '');
  const [reveal, setReveal] = useState(false);
  const [saving, setSaving] = useState(false);

  // Dismissed by a click elsewhere or by leaving the window.
  useEffect(() => {
    const onDown = (event: globalThis.MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose(false);
    };
    const onBlur = () => onClose(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('blur', onBlur);
    window.addEventListener('resize', onBlur);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onBlur);
    };
  }, [onClose]);

  const save = async (origin: VariableOrigin) => {
    setSaving(true);
    const saved = await onSave(origin, name, draft);
    setSaving(false);
    if (saved) onClose(true);
  };

  const originLabel = (origin: VariableOrigin) =>
    origin === 'environment' ? `Environment · ${environmentName ?? ''}` : `Collection · ${collectionName ?? ''}`;
  const changed = source !== undefined && draft !== source.value;
  const builtIn = source ? undefined : generatedVariable(name);
  const targets: VariableOrigin[] = builtIn ? [] : source ? [source.origin] : ([environmentName && 'environment', collectionName && 'collection'].filter(Boolean) as VariableOrigin[]);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={`Variable ${name}`}
      style={style}
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      onFocus={onPin}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose(true);
        }
      }}
      className="fixed z-50 max-w-[calc(100vw-16px)] overflow-hidden rounded-lg border border-(--c-343a46) bg-(--c-1a1e27) text-xs shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
    >
      <div className="flex items-center gap-2 border-b border-(--c-2b303b) px-3 py-2">
        <code className="min-w-0 flex-1 truncate font-mono text-[12px] text-(--c-e5e7eb)">{`{{${name}}}`}</code>
        {source ? (
          <span
            className={`max-w-[60%] shrink-0 truncate rounded px-1.5 py-0.5 text-[10px] font-medium ${
              source.origin === 'environment' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-blue-500/15 text-blue-300'
            }`}
            title={originLabel(source.origin)}
          >
            {originLabel(source.origin)}
          </span>
        ) : builtIn ? (
          <span className="shrink-0 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-300">Built in</span>
        ) : scripted ? (
          <span className="shrink-0 rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] font-medium text-blue-300">Set by a script</span>
        ) : (
          <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">Not defined</span>
        )}
      </div>

      <div className="space-y-2 px-3 py-2.5">
        {targets.length > 0 ? (
          <>
            <label className="block text-[11px] font-medium text-(--c-858d9b)" htmlFor={`variable-${name}`}>
              {source ? 'Value' : 'New value'}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id={`variable-${name}`}
                type={source?.secret && !reveal ? 'password' : 'text'}
                value={draft}
                spellCheck={false}
                placeholder={source ? '' : 'Value'}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && targets.length === 1 && (changed || !source)) {
                    event.preventDefault();
                    void save(targets[0]);
                  }
                }}
                className="h-7 min-w-0 flex-1 rounded-md border border-(--c-343a46) bg-(--c-14171d) px-2 font-mono text-[12px] text-(--c-e5e7eb) outline-none focus:border-blue-500"
              />
              {source?.secret && (
                <button
                  type="button"
                  onClick={() => setReveal((value) => !value)}
                  title={reveal ? 'Hide the value' : 'Show the value'}
                  className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] text-(--c-858d9b) hover:bg-(--c-252a33) hover:text-(--c-d5d8df)"
                >
                  <Lock size={12} />
                  {reveal ? 'Hide' : 'Show'}
                </button>
              )}
            </div>
            {source?.overrides && <p className="text-[11px] text-(--c-737d8d)">Overrides the value the collection defines.</p>}
          </>
        ) : (
          <p className="leading-relaxed text-(--c-858d9b)">
            {builtIn ? `${builtIn.description} A new value is made each time it is sent.` : 'Select an environment or save the request in a collection to define this variable.'}
          </p>
        )}
        <p className="truncate font-mono text-[11px] text-(--c-626b7a)" title={resolvedUrl}>
          {resolvedUrl}
        </p>
      </div>

      {targets.length > 0 && (
        <div className="flex items-center gap-2 border-t border-(--c-2b303b) bg-(--c-171a21) px-3 py-2">
          {source && (
            <button
              type="button"
              onClick={() => onOpenOrigin(source.origin)}
              className="flex min-w-0 items-center gap-1 text-[11px] text-(--c-858d9b) hover:text-(--c-d5d8df)"
            >
              <ExternalLink size={12} className="shrink-0" />
              <span className="truncate">{source.origin === 'environment' ? 'Open environment' : 'Open collection variables'}</span>
            </button>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {saving && <Loader2 size={13} className="animate-spin text-(--c-858d9b)" />}
            {source ? (
              <button
                type="button"
                disabled={!changed || saving}
                onClick={() => void save(source.origin)}
                className="h-6 rounded-md bg-blue-600 px-2.5 text-[11px] font-medium text-[white] hover:bg-blue-500 disabled:cursor-default disabled:bg-(--c-2b303b) disabled:text-(--c-626b7a)"
              >
                Save
              </button>
            ) : (
              targets.map((origin) => (
                <button
                  key={origin}
                  type="button"
                  disabled={saving}
                  onClick={() => void save(origin)}
                  className="h-6 rounded-md border border-(--c-343a46) px-2.5 text-[11px] font-medium text-(--c-d5d8df) hover:bg-(--c-252a33) disabled:opacity-50"
                >
                  {origin === 'environment' ? 'Add to environment' : 'Add to collection'}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
