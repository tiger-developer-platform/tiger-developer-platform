import type { BackupContents, BackupStatus } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState, type FormEvent } from 'react';

import { errorMessage } from '../api/client';
import DialogFrame from '../components/DialogFrame';
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../components/Modal';
import { hintClass, sectionTitleClass, Toggle } from '../components/settingsControls';
import { AlertTriangle, FileArchive, Loader2 } from '../icons';
import { confirmDialog } from '../lib/dialogs';
import { downloadBlob } from '../lib/download';
import { backupApi } from './api';
import { collectSettings } from './settings';

const MIN_PASSWORD = 8;

const dateText = (iso: string) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown date');

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
};

function restart() {
  if (window.desktopAPI?.windowCommand) void window.desktopAPI.windowCommand('relaunch');
}

/** Settings page: one-file backups of everything, and restoring one. */
export default function BackupSettingsPage() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'create' | 'open' | 'restore' | null>(null);
  const [withPassword, setWithPassword] = useState(true);
  const [password, setPassword] = useState('');
  const [repeated, setRepeated] = useState('');
  const [includeHistory, setIncludeHistory] = useState(true);
  const [saved, setSaved] = useState(false);
  const [opened, setOpened] = useState<{ id: string; name: string; contents: BackupContents | null } | null>(null);
  const [openPassword, setOpenPassword] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    backupApi.status().then(setStatus, (failure: unknown) => setError(errorMessage(failure, 'The backups could not be read.')));
    // The extracted copy is not kept when the page is left.
    return () => void backupApi.close().catch(() => undefined);
  }, []);

  const attempt = async (kind: NonNullable<typeof busy>, action: () => Promise<void>, fallback: string) => {
    setBusy(kind);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(errorMessage(failure, fallback));
    }
    setBusy(null);
  };

  const problem = !withPassword
    ? null
    : password.length < MIN_PASSWORD
      ? `Use at least ${MIN_PASSWORD} characters.`
      : password !== repeated
        ? 'The passwords are not the same.'
        : null;

  const create = (event: FormEvent) => {
    event.preventDefault();
    if (problem || busy) return;
    void attempt(
      'create',
      async () => {
        setSaved(false);
        const blob = await backupApi.create({ password: withPassword ? password : '', includeHistory, settings: collectSettings(), appVersion: __APP_VERSION__ });
        downloadBlob(`Tiger Developer Platform ${today()}.tigerbackup`, blob);
        setSaved(true);
        setPassword('');
        setRepeated('');
      },
      'The backup could not be made.',
    );
  };

  const choose = (file: File | undefined) => {
    if (!file) return;
    void attempt(
      'open',
      async () => {
        setOpened(null);
        setOpenPassword('');
        setOpened({ name: file.name, ...(await backupApi.open(file)) });
      },
      'The backup could not be read.',
    );
  };

  const unlock = (event: FormEvent) => {
    event.preventDefault();
    if (!opened || busy) return;
    void attempt('open', async () => setOpened({ ...opened, ...(await backupApi.unlock(opened.id, openPassword)) }), 'The backup could not be read.');
  };

  const prepare = async (action: () => Promise<BackupStatus>, message: string) => {
    if (!(await confirmDialog({ title: 'Restore', message, confirmLabel: 'Restore and Restart', danger: true }))) return;
    await attempt(
      'restore',
      async () => {
        setStatus(await action());
        setOpened(null);
        restart();
      },
      'The restore could not be prepared.',
    );
  };

  const errorLine = error && (
    <p role="alert" className="flex select-text items-start gap-1.5 text-xs text-red-400">
      <AlertTriangle size={13} className="mt-px shrink-0" />
      {error}
    </p>
  );

  return (
    <DialogFrame title="Backup" subtitle="Everything the app keeps in one file, to be safe or to move to another computer" icon={<FileArchive size={18} />} onClose={() => undefined}>
      <div className="space-y-6 overflow-auto p-5">
        {status?.pending && (
          <div className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-(--c-d5d8df)">
            <p>A restore is ready. It is made when the app starts again; what you change until then is replaced.</p>
            <div className="flex gap-2">
              {window.desktopAPI?.windowCommand && (
                <button type="button" onClick={restart} className={primaryButtonClass}>
                  Restart Now
                </button>
              )}
              <button type="button" disabled={busy !== null} onClick={() => void attempt('restore', async () => setStatus(await backupApi.cancel()), 'The restore could not be cancelled.')} className={secondaryButtonClass}>
                Cancel Restore
              </button>
            </div>
          </div>
        )}
        {errorLine}

        <form onSubmit={create} className="space-y-3">
          <h4 className={sectionTitleClass}>Make a backup</h4>
          <p className="text-xs leading-relaxed text-(--c-858d9b)">
            Connections, saved queries, HTTP collections, environments and certificates, scenarios, load tests, notes, AI chats, MCP servers, JDBC drivers, snippets and
            settings. Open tabs, added font files and the GitHub Copilot sign-in are not included.
          </p>
          <Toggle
            label="Include passwords and keys, and protect the file with a password"
            hint="The whole file is encrypted. Without the password it cannot be opened, and it cannot be recovered."
            checked={withPassword}
            onChange={setWithPassword}
          />
          {withPassword ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="backup-password" className={labelClass}>
                  Password of the file
                </label>
                <input id="backup-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className={inputClass} />
              </div>
              <div>
                <label htmlFor="backup-password-again" className={labelClass}>
                  Password again
                </label>
                <input id="backup-password-again" type="password" autoComplete="new-password" value={repeated} onChange={(event) => setRepeated(event.target.value)} className={inputClass} />
              </div>
            </div>
          ) : (
            <p className="flex items-start gap-1.5 text-xs text-amber-300">
              <AlertTriangle size={13} className="mt-px shrink-0" />
              Saved passwords, API keys and secret variables are left out: on another computer you enter them again. Anyone who has the file can read the rest, such as notes, queries and
              chats.
            </p>
          )}
          <Toggle label="Include run results and query history" hint="Results of scenarios and load tests can make the file large." checked={includeHistory} onChange={setIncludeHistory} />
          <div className="flex items-center gap-3">
            <button type="submit" disabled={problem !== null || busy !== null} className={`${primaryButtonClass} flex items-center gap-1.5`}>
              {busy === 'create' && <Loader2 size={13} className="animate-spin" />}
              Save Backup…
            </button>
            <span className="text-[11px] text-(--c-737d8d)">{password || repeated ? problem : saved ? 'The backup was made.' : ''}</span>
          </div>
        </form>

        <section className="space-y-3 border-t border-(--c-2b303b) pt-5">
          <h4 className={sectionTitleClass}>Restore a backup</h4>
          <p className="text-xs leading-relaxed text-(--c-858d9b)">
            Replaces everything in the app with what is in the backup, then restarts it. The data you have now is kept and can be brought back below. Only restore files you made yourself: a
            backup can hold programs that the app starts, such as MCP servers and JDBC drivers.
          </p>
          <button type="button" disabled={busy !== null} onClick={() => fileInput.current?.click()} className={`${secondaryButtonClass} flex items-center gap-1.5`}>
            {busy === 'open' && <Loader2 size={13} className="animate-spin" />}
            Choose Backup…
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".tigerbackup"
            aria-label="Backup file"
            className="hidden"
            onChange={(event) => {
              choose(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          {opened && !opened.contents && (
            <form onSubmit={unlock} className="space-y-2">
              <label htmlFor="backup-open-password" className={labelClass}>
                Password of {opened.name}
              </label>
              <div className="flex gap-2">
                <input id="backup-open-password" type="password" autoFocus autoComplete="off" value={openPassword} onChange={(event) => setOpenPassword(event.target.value)} className={inputClass} />
                <button type="submit" disabled={!openPassword || busy !== null} className={secondaryButtonClass}>
                  Open
                </button>
              </div>
            </form>
          )}
          {opened?.contents && (
            <div className="space-y-2 rounded-lg border border-(--c-2b303b) bg-(--c-171b24) p-3.5 text-xs text-(--c-d5d8df)">
              <p className="font-medium">
                {opened.name}: {dateText(opened.contents.createdAt)}, version {opened.contents.appVersion || 'unknown'}
              </p>
              <p className="text-(--c-9ca3af)">{opened.contents.counts.join(', ') || 'It has no saved items.'}</p>
              <p className="text-(--c-9ca3af)">
                {opened.contents.includesSecrets ? 'With passwords and keys' : 'Without passwords and keys'}
                {opened.contents.includesHistory ? '.' : ', without run results and query history.'}
              </p>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() =>
                  void prepare(
                    () => backupApi.restore(opened.id, collectSettings()),
                    `Replace everything in the app with the backup of ${dateText(opened.contents!.createdAt)}?\n\nThe app restarts. The data you have now is kept, so you can go back to it. Save open files first.`,
                  )
                }
                className={primaryButtonClass}
              >
                Restore…
              </button>
            </div>
          )}
        </section>

        {status !== null && status.previous.length > 0 && (
          <section className="space-y-2 border-t border-(--c-2b303b) pt-5">
            <h4 className={sectionTitleClass}>Data replaced by a restore</h4>
            <p className={hintClass}>Kept in the app's data folder.</p>
            <ul className="divide-y divide-(--c-252a33) rounded-md border border-(--c-252a33) text-xs text-(--c-d5d8df)">
              {status.previous.map((item) => (
                <li key={item.stamp} className="flex items-center gap-3 px-3 py-2">
                  <span className="min-w-0 flex-1">Replaced on {dateText(item.at)}</span>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() =>
                      void prepare(
                        () => backupApi.restorePrevious(item.stamp, collectSettings()),
                        `Go back to the data that was replaced on ${dateText(item.at)}?\n\nThe app restarts. The data you have now is kept as well. Save open files first.`,
                      )
                    }
                    className="shrink-0 text-blue-400 hover:underline"
                  >
                    Bring Back…
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </DialogFrame>
  );
}
