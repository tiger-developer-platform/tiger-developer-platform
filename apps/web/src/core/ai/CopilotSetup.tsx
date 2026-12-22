import { useEffect, useState } from 'react';
import type { CopilotStatus } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../api/client';
import { inputClass, labelClass, secondaryButtonClass } from '../components/Modal';
import { hintClass } from '../components/settingsControls';
import { aiApi } from './api';

const megabytes = (bytes: number) => `${Math.round(bytes / 1_000_000)} MB`;
const linkClass = 'text-[11px] text-blue-400 hover:underline disabled:opacity-50';
const isBusy = (status: CopilotStatus | null) => Boolean(status && (status.signIn || ['downloading', 'unpacking'].includes(status.runtime.state)));

/** Prepares GitHub Copilot: downloads its component when the user asks for it, then signs in to GitHub. */
export default function CopilotSetup({ onReady }: { onReady: (ready: boolean) => void }) {
  const [status, setStatus] = useState<CopilotStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [registry, setRegistry] = useState('');
  const [host, setHost] = useState('');
  const [copied, setCopied] = useState(false);

  const busy = isBusy(status);
  const ready = Boolean(status?.account) && !busy;
  useEffect(() => {
    onReady(ready);
  }, [ready, onReady]);

  // Once at first, then again and again while a download or a sign-in goes on.
  useEffect(() => {
    let current = true;
    let timer = 0;
    const read = async () => {
      try {
        const next = await aiApi.copilot.status();
        if (!current) return;
        setStatus(next);
        if (isBusy(next)) timer = window.setTimeout(() => void read(), 1000);
      } catch (reason) {
        if (current) setError(errorMessage(reason, 'The state of GitHub Copilot could not be read.'));
      }
    };
    timer = window.setTimeout(() => void read(), busy ? 1000 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [busy]);

  const run = async (action: () => Promise<CopilotStatus>) => {
    setPending(true);
    setError(null);
    try {
      setStatus(await action());
    } catch (reason) {
      setError(errorMessage(reason, 'GitHub Copilot could not be set up.'));
    } finally {
      setPending(false);
    }
  };

  const problem = error ?? status?.runtime.error ?? status?.error;
  const { runtime, signIn, account } = status ?? {};
  return (
    <div role="group" aria-label="GitHub Copilot" className="space-y-3 rounded border border-(--c-2b303b) bg-(--c-171b24) p-3 text-xs text-(--c-aab1bd)">
      {!runtime ? (
        !problem && <p>Loading…</p>
      ) : runtime.state === 'unsupported' ? (
        <p>GitHub Copilot is not available for this operating system.</p>
      ) : runtime.state === 'missing' ? (
        <>
          {runtime.outdated ? (
            <p role="status" className="leading-relaxed text-amber-300">
              This version of the app needs a newer Copilot component. Update it to go on using GitHub Copilot: a download of about 100 MB from npm, which replaces the
              old one.
            </p>
          ) : (
            <p className="leading-relaxed">
              Works with your GitHub account and Copilot plan, without an API key. It needs a component by GitHub and Microsoft: a download of about 100 MB from npm,
              250 to 300 MB on disk.
          </p>
          )}
          <button type="button" disabled={pending} onClick={() => void run(() => aiApi.copilot.download(registry.trim() ? { registry: registry.trim() } : {}))} className={secondaryButtonClass}>
            {runtime.outdated ? 'Update component' : 'Download component'}
          </button>
          <details>
            <summary className="cursor-pointer text-[11px] text-(--c-737d8d)">Download from a company npm registry</summary>
            <input
              aria-label="npm registry"
              value={registry}
              onChange={(event) => setRegistry(event.target.value)}
              placeholder="https://nexus.example.com/repository/npm"
              spellCheck={false}
              className={`${inputClass} mt-2 font-mono`}
            />
            <p className={hintClass}>For networks that block registry.npmjs.org. The file is checked against the published one either way.</p>
          </details>
        </>
      ) : runtime.state !== 'ready' ? (
        <>
          <p role="status">
            {runtime.state === 'unpacking'
              ? 'Unpacking…'
              : `Downloading… ${megabytes(runtime.received)}${runtime.total ? ` of ${megabytes(runtime.total)}` : ''}`}
          </p>
          <progress
            aria-label="Download"
            className="h-1.5 w-full accent-blue-600"
            max={runtime.total || 1}
            value={runtime.state === 'unpacking' || !runtime.total ? undefined : runtime.received}
          />
          <button type="button" disabled={pending} onClick={() => void run(aiApi.copilot.cancelDownload)} className={secondaryButtonClass}>
            Cancel
          </button>
        </>
      ) : signIn ? (
        <>
          <p>Enter this code on GitHub, with the account that has Copilot:</p>
          <div className="flex items-center gap-3">
            <code className="select-text rounded bg-(--c-111318) px-3 py-1.5 font-mono text-lg tracking-widest text-(--c-e5e7eb)">{signIn.userCode}</code>
            <button
              type="button"
              onClick={() => void navigator.clipboard.writeText(signIn.userCode).then(() => setCopied(true), () => setCopied(false))}
              className={linkClass}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p>
            <a href={signIn.verificationUri} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline">
              Open {signIn.verificationUri.replace(/^https:\/\//, '')}
            </a>
          </p>
          <p role="status" className="text-(--c-737d8d)">
            Waiting for GitHub…
          </p>
          <button type="button" disabled={pending} onClick={() => void run(aiApi.copilot.cancelSignIn)} className={secondaryButtonClass}>
            Cancel
          </button>
        </>
      ) : account ? (
        <>
          <p>
            Signed in as <span className="font-medium text-(--c-e5e7eb)">{account.login}</span>
            {account.host && account.host !== 'github.com' && ` at ${account.host}`}. Each analysis counts toward your Copilot usage.
          </p>
          <button
            type="button"
            disabled={pending}
            title="Also signs out the Copilot CLI on this computer, which shares the sign-in"
            onClick={() => void run(aiApi.copilot.signOut)}
            className={linkClass}
          >
            Sign out
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            disabled={pending}
            onClick={() => {
              setCopied(false);
              void run(() => aiApi.copilot.signIn(host.trim() ? { host: host.trim() } : {}));
            }}
            className={secondaryButtonClass}
          >
            {pending ? 'Contacting GitHub…' : 'Sign in with GitHub'}
          </button>
          <p className={hintClass}>With Copilot from your company, its administrator must allow the Copilot CLI in the Copilot policies.</p>
          <details>
            <summary className="cursor-pointer text-[11px] text-(--c-737d8d)">My company uses its own address (ghe.com)</summary>
            <label className={`${labelClass} mt-2`} htmlFor="copilot-host">
              Address
            </label>
            <input
              id="copilot-host"
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder="company.ghe.com"
              spellCheck={false}
              className={`${inputClass} font-mono`}
            />
          </details>
        </>
      )}
      {problem && (
        <p role="alert" className="break-words text-red-400">
          {problem}
        </p>
      )}
      {runtime?.state === 'ready' && !signIn && (
        <button type="button" disabled={pending} onClick={() => void run(aiApi.copilot.removeRuntime)} className={`${linkClass} block`}>
          Remove the downloaded component
        </button>
      )}
    </div>
  );
}
