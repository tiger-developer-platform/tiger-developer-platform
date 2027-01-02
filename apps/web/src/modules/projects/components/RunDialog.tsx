import type { Project, RunConfiguration, RunConfigurationPayload, RunField, RunTarget } from '@tiger-developer-platform/contracts';
import { useEffect, useState, type ClipboardEvent, type ReactNode } from 'react';

import { errorMessage } from '../../../core/api/client';
import ContextMenu from '../../../core/components/ContextMenu';
import Modal, { inputClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Copy, Play, Plus, Trash2, X } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import type { MenuEntry } from '../../../core/lib/menu';
import { fullPath } from '../lib/paths';
import { freeName, newConfiguration, pastedVariables, shortTarget, targetField } from '../lib/runs';
import { runsApi } from '../runsApi';
import type { Runs } from '../useRuns';
import ToolchainField from './ToolchainField';

interface RunDialogProps {
  runs: Runs;
  projects: Project[];
  initialId: string | null;
  /** Where a new one is added. */
  projectId: string;
  onRun: (configuration: RunConfiguration) => void;
  onClose: () => void;
}

/** One that is not saved yet has an id of its own, which begins like this. */
const NEW = 'new:';
const withNew = (payload: RunConfigurationPayload): RunConfiguration => ({ id: `${NEW}${crypto.randomUUID()}`, ...payload });
const isNew = ({ id }: RunConfiguration) => id.startsWith(NEW);
const smallButton = 'rounded p-1.5 text-(--c-858d9b) hover:bg-(--c-2b303b) hover:text-white disabled:pointer-events-none disabled:opacity-40';

function Labelled({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-(--c-aab1bd)">{label}</label>
      {children}
      {hint && <p className="mt-1 text-[11px] leading-4 text-(--c-737d8d)">{hint}</p>}
    </div>
  );
}

function FolderInput({ id, value, placeholder, file, onChange }: { id: string; value: string; placeholder?: string; file?: boolean; onChange: (value: string) => void }) {
  const select = file ? undefined : window.desktopAPI?.selectFile;
  return (
    <div className="flex gap-2">
      <input id={id} value={value} spellCheck={false} maxLength={4000} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} className={`${inputClass} font-mono text-xs`} />
      {select && <button type="button" onClick={() => void select('folder').then((chosen) => chosen && onChange(chosen))} className={secondaryButtonClass}>Browse…</button>}
    </div>
  );
}

function Variables({ env, onChange }: { env: RunConfiguration['env']; onChange: (env: RunConfiguration['env']) => void }) {
  // The last row is empty, for the next one.
  const rows = [...env, { name: '', value: '' }];
  const change = (index: number, patch: Partial<(typeof env)[number]>) => onChange(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)).filter((row, at) => at < env.length || row.name || row.value));
  const onPaste = (event: ClipboardEvent, index: number) => {
    const pasted = pastedVariables(event.clipboardData.getData('text'));
    if (!pasted) return;
    event.preventDefault();
    const names = new Set(pasted.map(({ name }) => name));
    onChange([...env.slice(0, index).filter(({ name }) => !names.has(name)), ...pasted, ...env.slice(index).filter(({ name }) => name && !names.has(name))]);
  };
  return (
    <div className="space-y-1.5">
      {rows.map(({ name, value }, index) => (
        <div key={index} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_28px] gap-1.5">
          <input aria-label="Name of the variable" value={name} placeholder="NAME" spellCheck={false} maxLength={500} onPaste={(event) => onPaste(event, index)} onChange={(event) => change(index, { name: event.target.value })} className={`${inputClass} font-mono text-xs`} />
          <input aria-label={`Value of ${name || 'the variable'}`} value={value} placeholder="value" spellCheck={false} maxLength={30_000} onChange={(event) => change(index, { value: event.target.value })} className={`${inputClass} font-mono text-xs`} />
          {index < env.length && <button type="button" aria-label={`Remove ${name}`} onClick={() => onChange(env.filter((_, at) => at !== index))} className={smallButton}><X size={13} /></button>}
        </div>
      ))}
    </div>
  );
}

/** The run configurations of all projects, and the settings of one. */
export default function RunDialog({ runs, projects, initialId, projectId, onRun, onClose }: RunDialogProps) {
  const { types } = runs;
  const [saved, setSaved] = useState(runs.configurations);
  /** As they are in the dialog; they are saved together. */
  const [list, setList] = useState(() => (runs.configurations.length || !types[0] ? runs.configurations : [withNew(newConfiguration(projectId, types[0], types[0].name))]));
  const [chosen, setChosen] = useState(initialId);
  const [targets, setTargets] = useState<Record<string, RunTarget[]>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const current = list.find(({ id }) => id === chosen) ?? list[0];
  const type = types.find(({ id }) => id === current?.type);
  const project = projects.find(({ id }) => id === current?.projectId);
  const currentKey = current && type && `${current.projectId}:${type.id}`;
  useEffect(() => {
    if (!currentKey) return;
    const [inProject, ofType] = currentKey.split(':');
    let ended = false;
    runsApi.targets(inProject, ofType).then(
      (found) => !ended && setTargets((before) => ({ ...before, [currentKey]: found })),
      () => undefined,
    );
    return () => {
      ended = true;
    };
  }, [currentKey]);
  const found = currentKey ? targets[currentKey] : undefined;

  const change = (patch: Partial<RunConfiguration>) => setList((before) => before.map((item) => (item === current ? { ...item, ...patch } : item)));
  const setSetting = (field: RunField, value: string) => {
    if (!current) return;
    const before = current.settings[field.name] ?? '';
    // The name follows what is run, until the user gives one.
    const named = field.kind === 'target' && value && (current.name === type?.name || current.name === shortTarget(before));
    change({ settings: { ...current.settings, [field.name]: value }, ...(named && { name: shortTarget(value) }) });
  };
  const addNew = (configuration: RunConfiguration) => {
    setList((before) => [...before, configuration]);
    setChosen(configuration.id);
  };
  const openAdd = (button: HTMLElement) => {
    const { left, bottom } = button.getBoundingClientRect();
    const create = (inProject: Project, typeId = types[0]?.id) => {
      const wanted = types.find(({ id }) => id === typeId);
      if (wanted) addNew(withNew(newConfiguration(inProject.id, wanted, wanted.name)));
    };
    const there = projects.filter(({ missing }) => !missing);
    setMenu({ x: left, y: bottom + 2, items: there.map((item) => (types.length > 1 ? { label: item.name, onSelect: () => undefined, submenu: types.map(({ id, name }) => ({ label: name, onSelect: () => create(item, id) })) } : { label: `${types[0]?.name} in ${item.name}`, onSelect: () => create(item) })) });
  };

  const before = new Map(saved.map((item) => [item.id, JSON.stringify(item)]));
  const changed = list.filter((item) => before.get(item.id) !== JSON.stringify(item));
  // One that was only opened, without anything in it, is not missed.
  const worth = changed.filter((item) => !isNew(item) || Boolean(item.settings[targetField(types.find(({ id }) => id === item.type)!)]) || item.args || item.env.length);

  const close = async () => {
    if (worth.length === 0 || (await confirmDialog({ title: 'Run Configurations', message: 'Close without saving the changes?', confirmLabel: 'Close', danger: true }))) onClose();
  };
  const save = async (run: boolean) => {
    setBusy(true);
    setError(null);
    let all = list;
    let wanted = current?.id;
    try {
      for (const item of run || worth.length === 0 ? [...new Set([...worth, ...changed.filter((other) => other === current)])] : worth) {
        setChosen(item.id);
        const { id, ...payload } = item;
        const result = isNew(item) ? await runsApi.create(payload) : await runsApi.update(id, payload);
        if (wanted === id) wanted = result.id;
        all = all.map((other) => (other.id === id ? result : other));
        // What is saved stays so when the next one fails.
        setList(all);
        setSaved((known) => [...known.filter((other) => other.id !== result.id), result]);
        setChosen(result.id);
      }
      await runs.reload();
      if (wanted) runs.select(wanted);
      onClose();
      const configuration = all.find(({ id }) => id === wanted);
      if (run && configuration) onRun(configuration);
    } catch (failure) {
      setError(errorMessage(failure, 'It could not be saved.'));
      setBusy(false);
    }
  };
  const remove = async (item: RunConfiguration) => {
    if (!isNew(item)) {
      const live = (runs.runOf(item.id)?.state ?? 'ended') !== 'ended';
      if (!(await confirmDialog({ title: 'Delete Run Configuration', message: `Delete "${item.name}"?${live ? '\n\nIt is running and will be stopped.' : ''}`, confirmLabel: 'Delete', danger: true }))) return;
      try {
        await runsApi.remove(item.id);
        await runs.reload();
      } catch (failure) {
        setError(errorMessage(failure, 'It could not be deleted.'));
        return;
      }
    }
    setList((items) => items.filter((other) => other.id !== item.id));
  };

  const input = (field: RunField) => {
    const id = `run-${field.name}`;
    const value = current?.settings[field.name] ?? '';
    const set = (next: string) => setSetting(field, next);
    switch (field.kind) {
      case 'toolchain':
        return type && <ToolchainField key={current?.id} id={id} type={type} value={value} onChange={set} />;
      case 'target':
        return (
          <>
            <input id={id} list={`${id}-list`} value={value} required={field.required} spellCheck={false} maxLength={1000} placeholder={field.placeholder} onChange={(event) => set(event.target.value)} className={`${inputClass} font-mono text-xs`} />
            <datalist id={`${id}-list`}>{found?.map((item) => <option key={`${item.value}:${item.path}`} value={item.value}>{item.path}</option>)}</datalist>
            {!value && found && found.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {found.slice(0, 8).map((item) => <button key={`${item.value}:${item.path}`} type="button" title={`${item.value}\n${item.path}`} onClick={() => set(item.value)} className="rounded border border-(--c-343a46) px-2 py-0.5 text-[11px] text-(--c-aab1bd) hover:bg-(--c-252a34) hover:text-white">{shortTarget(item.value)}</button>)}
                {found.length > 8 && <span className="py-0.5 text-[11px] text-(--c-737d8d)">and {found.length - 8} more in the list</span>}
              </div>
            )}
            {!value && found?.length === 0 && <p className="mt-1 text-[11px] text-(--c-737d8d)">None was found in this project.</p>}
          </>
        );
      case 'folder':
        return <FolderInput id={id} value={value} placeholder={field.placeholder} onChange={set} />;
      default:
        return <input id={id} value={value} required={field.required} spellCheck={false} maxLength={20_000} placeholder={field.placeholder} onChange={(event) => set(event.target.value)} className={`${inputClass} font-mono text-xs`} />;
    }
  };
  const optional = type?.fields.filter((field) => field.kind === 'folder' || field.name.startsWith('build')) ?? [];
  const main = type?.fields.filter((field) => !optional.includes(field)) ?? [];

  return (
    <Modal
      title="Run Configurations"
      subtitle="What to run in your projects, and how"
      icon={<Play size={17} />}
      widthClass="max-w-[900px]"
      onClose={() => void close()}
      footer={
        <>
          {error && <p role="alert" className="mr-auto min-w-0 whitespace-pre-wrap break-words text-left text-xs text-red-300">{error}</p>}
          <button type="button" onClick={() => void close()} className={secondaryButtonClass}>Cancel</button>
          <button type="button" disabled={busy || worth.length === 0} onClick={() => void save(false)} className={secondaryButtonClass}>Save</button>
          <button type="submit" form="run-configuration" disabled={busy || !current} className={`${primaryButtonClass} whitespace-nowrap`}>{worth.length ? 'Save and Run' : 'Run'}</button>
        </>
      }
    >
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      <div className="grid h-[min(560px,calc(85vh-170px))] grid-cols-[230px_minmax(0,1fr)]">
        <div className="flex min-h-0 flex-col border-r border-(--c-2b303b)">
          <div className="flex items-center gap-0.5 border-b border-(--c-2b303b) p-1.5">
            <button type="button" title="Add" aria-label="Add" aria-haspopup="menu" onClick={(event) => openAdd(event.currentTarget)} className={smallButton}><Plus size={14} /></button>
            <button type="button" title="Duplicate" aria-label="Duplicate" disabled={!current} onClick={() => current && addNew({ ...current, id: `${NEW}${crypto.randomUUID()}`, name: freeName(current.name, list.filter((item) => item.projectId === current.projectId)) })} className={smallButton}><Copy size={14} /></button>
            <button type="button" title="Delete" aria-label="Delete" disabled={!current} onClick={() => current && void remove(current)} className={smallButton}><Trash2 size={14} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
            {projects.map((item) => {
              const own = list.filter((configuration) => configuration.projectId === item.id);
              if (own.length === 0) return null;
              return (
                <div key={item.id} className="mb-2">
                  <p className="truncate px-3 py-1 text-[11px] font-medium text-(--c-858d9b)" title={item.path}>{item.name}</p>
                  {own.map((configuration) => (
                    <button key={configuration.id} type="button" aria-current={configuration === current} onClick={() => setChosen(configuration.id)} className={`flex h-7 w-full items-center gap-2 px-4 text-left text-xs ${configuration === current ? 'bg-blue-500/15 text-white' : 'text-(--c-c4c9d2) hover:bg-(--c-202530)'}`}>
                      <span className="min-w-0 flex-1 truncate">{configuration.name || 'Without a name'}</span>
                      {changed.includes(configuration) && <span title="Not saved" className="size-1.5 shrink-0 rounded-full bg-amber-400" />}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
        {current && type ? (
          <form
            id="run-configuration"
            className="min-h-0 space-y-4 overflow-y-auto p-5"
            onSubmit={(event) => {
              event.preventDefault();
              void save(true);
            }}
          >
            <Labelled id="run-name" label="Name">
              <input id="run-name" value={current.name} required maxLength={200} onChange={(event) => change({ name: event.target.value })} className={inputClass} />
            </Labelled>
            {main.map((field) => <Labelled key={field.name} id={`run-${field.name}`} label={field.label} hint={field.hint}>{input(field)}</Labelled>)}
            <Labelled id="run-args" label="Program arguments" hint='Separated by spaces; put "quotes" around those that have some.'>
              <input id="run-args" value={current.args} spellCheck={false} maxLength={20_000} onChange={(event) => change({ args: event.target.value })} className={`${inputClass} font-mono text-xs`} />
            </Labelled>
            <div>
              <p className="mb-1.5 text-xs font-medium text-(--c-aab1bd)">Environment variables</p>
              <Variables key={current.id} env={current.env} onChange={(env) => change({ env })} />
              <p className="mt-1 text-[11px] leading-4 text-(--c-737d8d)">Several can be pasted at once, as lines NAME=value. They are stored encrypted, as are the arguments and options.</p>
            </div>
            <Labelled id="run-env-file" label="File with variables" hint="In the project, such as .env. Those above win.">
              <FolderInput id="run-env-file" file value={current.envFile} placeholder=".env" onChange={(envFile) => change({ envFile })} />
            </Labelled>
            <Labelled id="run-directory" label="Working directory">
              <FolderInput id="run-directory" value={current.workingDirectory} placeholder={project && fullPath(project, '')} onChange={(workingDirectory) => change({ workingDirectory })} />
            </Labelled>
            {optional.map((field) => <Labelled key={field.name} id={`run-${field.name}`} label={field.label} hint={field.hint}>{input(field)}</Labelled>)}
          </form>
        ) : (
          <p className="p-8 text-center text-xs text-(--c-858d9b)">Add a configuration with + to run a program of a project.</p>
        )}
      </div>
    </Modal>
  );
}
