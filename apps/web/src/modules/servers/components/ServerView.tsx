import type { ManagedServer, ServerProduct } from '@tiger-developer-platform/contracts';
import { useEffect, useState, type ReactNode } from 'react';

import { errorMessage } from '../../../core/api/client';
import { inputClass } from '../../../core/components/Modal';
import SubTabs from '../../../core/components/SubTabs';
import { Folder, Trash2 } from '../../../core/icons';
import { serversApi } from '../api';
import { duration, megabytes } from '../lib/servers';
import LogView from './LogView';
import { ExtraField, Field, PortField, SettingsFields } from './SettingsFields';
import { CopyButton, iconButtonClass, mainButtonClass, plainButtonClass, ProductIcon, ProgressBar, RunButtons, StateText, type ServerActions } from './ui';

interface ServerViewProps extends ServerActions {
  server: ManagedServer;
  product: ServerProduct | null;
  visible: boolean;
  watch: () => () => void;
  onSaved: () => void;
  onOpenFolder: ((server: ManagedServer) => void) | null;
  onChangeProgram: (server: ManagedServer) => void;
  onRemove: (server: ManagedServer) => void;
}

/** One server: how it is, how to connect to it, its log and its settings. */
export default function ServerView(props: ServerViewProps) {
  const { server, product, visible, watch } = props;
  const [page, setPage] = useState<'log' | 'settings'>('log');
  useEffect(() => (visible ? watch() : undefined), [visible, watch]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-0f1117) text-(--c-d5d8df)">
      <header className="shrink-0 border-b border-(--c-252a33) px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <ProductIcon product={server.product} size={20} />
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-(--c-e5e7eb)">{server.name}</h2>
            <p className="text-[11px] text-(--c-858d9b)">{product?.name ?? server.product} {server.version}</p>
          </div>
          <StateText state={server.state} />
          <div className="ml-auto flex items-center gap-2">
            <RunButtons {...props} />
            {props.onOpenFolder && (
              <button type="button" title="Open its folder" aria-label="Open its folder" onClick={() => props.onOpenFolder!(server)} className={iconButtonClass}>
                <Folder size={14} />
              </button>
            )}
            <button type="button" title="Delete…" aria-label="Delete the server" onClick={() => props.onRemove(server)} className={iconButtonClass}>
              <Trash2 size={14} />
            </button>
          </div>
        </div>
        <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-xs">
          {server.connection.map(({ label, value }) => (
            <Detail key={label} label={label}>
              <span className="select-text font-mono">{value}</span>
              <CopyButton label={`Copy ${label}`} text={() => value} />
            </Detail>
          ))}
          {server.savedSecrets.map((name) => <Secret key={name} serverId={server.id} name={name} label={product?.fields.find((field) => field.name === name)?.label ?? name} />)}
          {server.startedAt && <UpTime key={server.startedAt} since={server.startedAt} />}
          {server.memory !== null && <Detail label="Memory">{megabytes(server.memory)}</Detail>}
          {server.pid !== null && <Detail label="Process">{server.pid}</Detail>}
        </dl>
      </header>
      {server.progress && (
        <div className="shrink-0 border-b border-(--c-252a33) px-4 py-3">
          <ProgressBar server={server} />
        </div>
      )}
      {server.problem && (
        <div className="flex shrink-0 items-start gap-3 border-b border-red-500/30 bg-red-500/10 px-4 py-2.5">
          <p role="alert" className="max-h-40 min-w-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-words text-xs leading-5 text-red-300">{server.problem}</p>
          <button type="button" onClick={() => props.onChangeProgram(server)} className={`${plainButtonClass} shrink-0`}>Change Program…</button>
        </div>
      )}
      {server.restartNeeded && server.state === 'running' && (
        <div className="flex shrink-0 items-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-300">
          The new settings are used after a restart.
          <button type="button" onClick={() => props.onRestart(server)} className={plainButtonClass}>Restart Now</button>
        </div>
      )}
      <SubTabs label="Server" value={page} onChange={setPage} items={[{ id: 'log', label: 'Log' }, { id: 'settings', label: 'Settings' }]} />
      {/* Both stay, so that neither the place in the log nor unsaved settings are lost. */}
      <div className={`min-h-0 flex-1 ${page === 'log' ? '' : 'hidden'}`}>
        <LogView serverId={server.id} visible={visible && page === 'log'} />
      </div>
      <div className={`min-h-0 flex-1 overflow-auto ${page === 'settings' ? '' : 'hidden'}`}>{product && <ServerSettingsForm server={server} product={product} onSaved={props.onSaved} onChangeProgram={() => props.onChangeProgram(server)} />}</div>
    </div>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <dt className="text-(--c-737d8d)">{label}</dt>
      <dd className="flex items-center gap-1 tabular-nums">{children}</dd>
    </div>
  );
}

function UpTime({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <Detail label="Up">{duration(now - Date.parse(since))}</Detail>;
}

/** Asked for only when it is wanted. */
function Secret({ serverId, name, label }: { serverId: string; name: string; label: string }) {
  const [value, setValue] = useState<string | null>(null);
  const toggle = async () => setValue(value === null ? await serversApi.secret(serverId, name) : null);
  return (
    <Detail label={label}>
      <button type="button" title={value === null ? 'Show' : 'Hide'} onClick={() => void toggle().catch(() => undefined)} className="rounded px-1 font-mono hover:bg-(--c-252a34)">{value ?? '••••••'}</button>
      <CopyButton label={`Copy ${label}`} text={() => serversApi.secret(serverId, name)} />
    </Detail>
  );
}

const formOf = ({ name, port, settings, extra }: ManagedServer) => ({ name, port, settings, extra });

function ServerSettingsForm({ server, product, onSaved, onChangeProgram }: { server: ManagedServer; product: ServerProduct; onSaved: () => void; onChangeProgram: () => void }) {
  const [form, setForm] = useState(() => formOf(server));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fixed = product.fields.filter((field) => field.fixed && field.kind !== 'secret');
  const changed = JSON.stringify(form) !== JSON.stringify(formOf(server));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      setForm(formOf(await serversApi.update(server.id, { ...form, name: form.name.trim() })));
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure, 'The settings could not be saved.'));
    }
    setBusy(false);
  };

  return (
    <form
      className="max-w-[600px] space-y-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_150px] gap-4">
        <Field id={`${server.id}-name`} label="Name">
          <input id={`${server.id}-name`} value={form.name} required maxLength={100} onChange={(event) => setForm({ ...form, name: event.target.value })} className={inputClass} />
        </Field>
        <PortField id={`${server.id}-port`} port={form.port} onChange={(port) => setForm({ ...form, port })} />
      </div>
      <div className="flex items-center gap-3 rounded-md border border-(--c-2b303b) px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-(--c-d5d8df)">Program: {product.name} {server.version}</p>
          <p className="mt-0.5 break-all text-[11px] leading-4 text-(--c-737d8d)">{server.home ? <>Your installation in <span className="select-text font-mono">{server.home}</span>. Nothing is changed there.</> : 'Files of the app. You can use an installation on this computer instead.'}</p>
        </div>
        <button type="button" onClick={onChangeProgram} className={`${plainButtonClass} shrink-0`}>Change…</button>
      </div>
      <SettingsFields idPrefix={server.id} fields={product.fields.filter((field) => !field.fixed)} settings={form.settings} onChange={(name, value) => setForm((before) => ({ ...before, settings: { ...before.settings, [name]: value } }))} />
      <ExtraField id={`${server.id}-extra`} product={product} value={form.extra} onChange={(extra) => setForm({ ...form, extra })} />
      {fixed.length > 0 && <p className="text-[11px] leading-4 text-(--c-737d8d)">Set when it was created: {fixed.map((field) => `${field.label} ${String(server.settings[field.name])}`).join(', ')}.</p>}
      <p className="break-all text-[11px] leading-4 text-(--c-737d8d)">Folder: <span className="select-text font-mono">{server.directory}</span></p>
      {error && <p role="alert" className="whitespace-pre-wrap rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs leading-5 text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !changed} className={mainButtonClass}>Save</button>
        <button type="button" disabled={busy || !changed} onClick={() => setForm(formOf(server))} className={plainButtonClass}>Undo Changes</button>
      </div>
    </form>
  );
}
