import type { RunType, Toolchain, ToolchainReleases, Toolchains } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { inputClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Loader2, Trash2 } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { runsApi } from '../runsApi';

interface ToolchainFieldProps {
  id: string;
  type: RunType;
  /** Folder of the one that is chosen; '' for the best one there is. */
  value: string;
  onChange: (home: string) => void;
}

const POLL_MS = 700;
const linkClass = 'font-medium text-blue-400 hover:underline disabled:opacity-50';
const label = ({ name, version, complete }: Toolchain) => `${version.replace(/(\.0)+$/, '')} · ${name}${complete ? '' : ' (cannot build)'}`;

/** What runs the program: one of this computer, one in a folder, or one that is downloaded. */
export default function ToolchainField({ id, type, value, onChange }: ToolchainFieldProps) {
  const [list, setList] = useState<Toolchains | null>(null);
  const [releases, setReleases] = useState<ToolchainReleases | null>(null);
  const [release, setRelease] = useState('');
  const [mode, setMode] = useState<'choose' | 'folder' | 'download'>('choose');
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** Downloads that were started here: the one that is ready is chosen. */
  const wanted = useRef<string | null>(null);
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  });

  const load = useCallback(async () => {
    try {
      const found = await runsApi.toolchains(type.id);
      setList(found);
      const ready = found.downloads.find((download) => download.release === wanted.current && download.home);
      if (ready?.home) {
        wanted.current = null;
        change.current(ready.home);
        setMode('choose');
      }
    } catch (failure) {
      setError(errorMessage(failure, 'What is on this computer could not be listed.'));
    }
  }, [type.id]);
  const busy = list?.downloads.some((download) => download.progress) ?? false;
  useEffect(() => {
    const timer = window.setTimeout(() => void load());
    return () => window.clearTimeout(timer);
  }, [load]);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, load]);

  const attempt = async (action: () => Promise<unknown>, fallback: string) => {
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure, fallback));
    }
  };
  const takeFolder = (path: string) =>
    attempt(async () => {
      const found = await runsApi.checkToolchain(type.id, path);
      onChange(found.home);
      setFolder('');
      setMode('choose');
    }, 'The folder could not be checked.');
  const browse = async () => {
    const chosen = await window.desktopAPI?.selectFile?.('folder');
    if (chosen) await takeFolder(chosen);
  };
  const showDownload = () => {
    setMode('download');
    void attempt(async () => {
      const found = releases ?? (await runsApi.releases(type.id));
      setReleases(found);
      setRelease((before) => before || (found.releases.find((item) => item.longTerm) ?? found.releases[0])?.release || '');
    }, 'The versions could not be loaded.');
  };
  const download = () =>
    attempt(async () => {
      wanted.current = release;
      await runsApi.download(type.id, release);
      await load();
    }, 'The download could not be started.');
  const remove = async (toolchain: Toolchain) => {
    if (!(await confirmDialog({ title: `Delete ${type.name}`, message: `Delete ${type.name} ${toolchain.version}, which the app has downloaded?\n\nRun configurations that use it need another one.`, confirmLabel: 'Delete', danger: true }))) return;
    await attempt(async () => {
      await runsApi.deleteToolchain(type.id, toolchain.home);
      if (value === toolchain.home) onChange('');
      await load();
    }, 'It could not be deleted.');
  };

  const best = list?.installed.find((item) => item.home === list.defaultHome);
  const current = list?.installed.find((item) => item.home === value);
  const shown = value ? current : best;
  return (
    <div>
      <div className="flex gap-2">
        <select id={id} value={value} disabled={!list} onChange={(event) => onChange(event.target.value)} className={inputClass}>
          <option value="">{list ? (best ? `Automatic (${label(best)})` : 'Automatic (none was found)') : 'Looking on this computer…'}</option>
          {value && !current && <option value={value}>{value}</option>}
          {list?.installed.map((item) => <option key={item.home} value={item.home}>{label(item)}{item.managed ? ' · downloaded' : ''}</option>)}
        </select>
        {current?.managed && (
          <button type="button" title="Delete this download" aria-label="Delete this download" onClick={() => void remove(current)} className="shrink-0 rounded-md px-2 text-(--c-858d9b) hover:bg-(--c-2b303b) hover:text-red-400">
            <Trash2 size={14} />
          </button>
        )}
      </div>
      <p className="mt-1 truncate text-[11px] leading-4 text-(--c-737d8d)" title={shown?.home}>{shown?.home}</p>
      <p className="mt-1 flex gap-4 text-[11px]">
        <button type="button" onClick={() => setMode(mode === 'folder' ? 'choose' : 'folder')} className={linkClass}>Use a folder…</button>
        <button type="button" onClick={() => (mode === 'download' ? setMode('choose') : showDownload())} className={linkClass}>Download…</button>
      </p>
      {mode === 'folder' && (
        <div className="mt-2 flex gap-2">
          <input
            autoFocus
            value={folder}
            spellCheck={false}
            aria-label={`Folder of ${type.name}`}
            placeholder="Full path of the folder that has bin in it"
            onChange={(event) => setFolder(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              void takeFolder(folder);
            }}
            className={`${inputClass} font-mono text-xs`}
          />
          <button type="button" disabled={!folder.trim()} onClick={() => void takeFolder(folder)} className={secondaryButtonClass}>Use</button>
          {window.desktopAPI?.selectFile && <button type="button" onClick={() => void browse()} className={secondaryButtonClass}>Browse…</button>}
        </div>
      )}
      {mode === 'download' && releases && (
        <div className="mt-2">
          <div className="flex gap-2">
            <select aria-label="Version to download" value={release} onChange={(event) => setRelease(event.target.value)} className={inputClass}>
              {releases.releases.map((item) => <option key={item.release} value={item.release}>{type.name} {item.release}{item.longTerm ? ' (long-term support)' : ''}</option>)}
            </select>
            <button type="button" disabled={list?.downloads.some((item) => item.release === release && item.progress)} onClick={() => void download()} className={secondaryButtonClass}>Download</button>
          </div>
          <p className="mt-1 text-[11px] leading-4 text-(--c-737d8d)">{releases.source}. About 200 MB.</p>
        </div>
      )}
      {list?.downloads.filter((item) => item.progress).map(({ release: name, progress }) => (
        <div key={name} className="mt-2 flex items-center gap-2 text-[11px] text-(--c-aab1bd)">
          <Loader2 size={12} className="shrink-0 animate-spin" />
          <span className="min-w-0 flex-1 tabular-nums">
            {type.name} {name}: {progress!.step === 'unpack' ? 'unpacking…' : `${(progress!.done / 1e6).toFixed(0)}${progress!.total ? ` of ${(progress!.total / 1e6).toFixed(0)}` : ''} MB`}
          </span>
          <button type="button" onClick={() => void attempt(() => runsApi.cancelDownload(type.id, name).then(load), 'It could not be cancelled.')} className={linkClass}>Cancel</button>
        </div>
      ))}
      {[error, ...(list?.downloads.map((item) => item.error) ?? [])].filter(Boolean).map((text) => (
        <p key={text} role="alert" className="mt-2 whitespace-pre-wrap text-[11px] leading-4 text-red-300">{text}</p>
      ))}
    </div>
  );
}
