import { useEffect, useId, useRef, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Check, ChevronDown, Plus, Table2 } from '../../../core/icons';
import { databasesApi, type SchemaRef } from '../../../core/api/databases';
import { SHOWN_TABLES, targetChoices } from '../lib/target-tables';

interface TargetTablePickerProps {
  target: SchemaRef;
  value: string;
  onPick: (table: string) => void;
  /** Only tables that are there can be chosen. */
  existing?: boolean;
  label?: string;
}

/** The target table: one of the tables in the target schema, or the name of a new one. */
export default function TargetTablePicker({ target, value, onPick, existing = false, label = 'Target table' }: TargetTablePickerProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  /** Text typed since the list opened; null shows every table. */
  const [typed, setTyped] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [loaded, setLoaded] = useState<{ tables: string[] | null; error: string | null }>({ tables: null, error: null });

  // Read each time the list opens: a table may have been created meanwhile.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    databasesApi.tables(target.connectionId, target.schema).then(
      // Rows are not written into views.
      ({ tables }) => !cancelled && setLoaded({ tables: tables.filter((table) => table.type === 'table').map((table) => table.name), error: null }),
      (error: unknown) => !cancelled && setLoaded({ tables: null, error: errorMessage(error, 'The tables of the target could not be loaded.') }),
    );
    return () => {
      cancelled = true;
    };
  }, [open, target.connectionId, target.schema]);

  const choices = targetChoices(loaded.tables, typed ?? '').filter((choice) => choice.exists || !existing);
  const matches = choices.filter((choice) => choice.exists).length;

  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const show = () => {
    if (open) return;
    setOpen(true);
    setTyped(null);
    setActive(0);
    input.current?.select();
  };
  const close = () => {
    setOpen(false);
    setTyped(null);
  };
  const pick = (name: string) => {
    close();
    input.current?.blur();
    if (name !== value) onPick(name);
  };

  return (
    <div className={`relative ${existing ? 'w-full' : 'w-64'}`}>
      <input
        ref={input}
        role="combobox"
        aria-label={label}
        placeholder={existing ? 'Choose a table…' : undefined}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && choices[active] ? `${id}-${active}` : undefined}
        title={existing ? value : 'The table the rows go to: choose one of the target, or type a new name'}
        value={typed ?? value}
        spellCheck={false}
        autoComplete="off"
        onClick={show}
        onBlur={close}
        onChange={(event) => {
          setOpen(true);
          setTyped(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) show();
            else setActive(Math.max(0, Math.min(choices.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1))));
          } else if (event.key === 'Enter' && open) {
            event.preventDefault();
            // Opened and nothing typed or moved to: the table stays.
            if (typed === null && active === 0) close();
            else if (choices[active]) pick(choices[active].name);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        className="h-7 w-full rounded-md border border-(--c-303541) bg-(--c-1c2029) pl-2 pr-7 text-gray-200 outline-none focus:border-blue-500"
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Show the tables for ${label.toLowerCase()}`}
        onMouseDown={(event) => {
          // The field keeps the focus; losing it closes the list.
          event.preventDefault();
          if (open) close();
          else {
            input.current?.focus();
            show();
          }
        }}
        className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-500 hover:text-white"
      >
        <ChevronDown size={14} />
      </button>
      {open && (
        <ul
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-label={`Tables for ${label.toLowerCase()}`}
          onMouseDown={(event) => event.preventDefault()}
          className="absolute left-0 top-full z-40 mt-1 max-h-72 w-80 overflow-y-auto overscroll-contain rounded-md border border-(--c-343a46) bg-(--c-1a1e27) p-1 shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
        >
          {loaded.error && <li className="px-2 py-1.5 text-red-400">{loaded.error}</li>}
          {!loaded.tables && !loaded.error && <li className="px-2 py-1.5 text-gray-500">Loading tables…</li>}
          {loaded.tables && matches === 0 && <li className="px-2 py-1.5 text-gray-500">{typed?.trim() ? 'No table with this name.' : existing ? 'The schema has no tables.' : 'The target has no tables yet. Type a name for a new one.'}</li>}
          {choices.map((choice, index) => (
            <li
              key={`${choice.exists}${choice.name}`}
              id={`${id}-${index}`}
              data-index={index}
              role="option"
              aria-selected={choice.name === value}
              onMouseEnter={() => setActive(index)}
              onClick={() => pick(choice.name)}
              className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 ${index === active ? 'bg-(--c-252b36)' : ''} ${choice.exists ? 'text-gray-200' : 'text-emerald-400'}`}
            >
              {choice.exists ? <Table2 size={12} className="shrink-0 text-gray-500" /> : <Plus size={12} className="shrink-0" />}
              <span className="min-w-0 flex-1 truncate" title={choice.name}>{choice.exists ? choice.name : loaded.tables ? `New table "${choice.name}"` : `Use "${choice.name}"`}</span>
              {choice.exists && choice.name === value && <Check size={12} className="shrink-0 text-blue-400" />}
            </li>
          ))}
          {matches === SHOWN_TABLES && <li className="px-2 py-1.5 text-gray-500">Type to find more tables.</li>}
        </ul>
      )}
    </div>
  );
}
