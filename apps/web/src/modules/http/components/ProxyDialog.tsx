import { useEffect, useState } from 'react';
import type { HttpProxySettings } from '@tiger-developer-platform/contracts';
import DialogFrame from '../../../core/components/DialogFrame';
import { useSettingsEmbedding, useUnsavedQuestion } from '../../../core/components/settingsEmbedding';

import { errorMessage } from '../../../core/api/client';
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Toggle } from '../../../core/components/settingsControls';
import { ShieldCheck } from '../../../core/icons';
import { httpApi } from '../api';
import CertificateViews, { type CertificateView } from './CertificateViews';
import { confirmDialog } from '../../../core/lib/dialogs';

interface ProxyDialogProps {
  onView: (view: CertificateView) => void;
  onClose: () => void;
}

interface Draft {
  enabled: boolean;
  url: string;
  username: string;
  /** Typed password; empty keeps the saved one unless `clearPassword`. */
  password: string;
  clearPassword: boolean;
  /** One host per line (commas also separate). */
  bypass: string;
}

const toDraft = (settings: HttpProxySettings): Draft => ({
  enabled: settings.enabled,
  url: settings.url,
  username: settings.username,
  password: '',
  clearPassword: false,
  bypass: settings.bypass.join('\n'),
});

/** The proxy HTTP client requests, WebSocket connections and OAuth token calls go through. */
export default function ProxyDialog({ onView, onClose }: ProxyDialogProps) {
  const [settings, setSettings] = useState<HttpProxySettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const embedded = useSettingsEmbedding() !== null;
  useUnsavedQuestion(dirty ? 'Discard the changes to the proxy settings?' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let current = true;
    httpApi
      .proxy()
      .then((next) => {
        if (!current) return;
        setSettings(next);
        setDraft(toDraft(next));
      })
      .catch((reason: unknown) => current && setError(errorMessage(reason, 'The proxy settings could not be read.')));
    return () => {
      current = false;
    };
  }, []);

  const update = (patch: Partial<Draft>) => {
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));
    setDirty(true);
    setSaved(false);
  };

  const leave = async () => !dirty || confirmDialog({ message: 'Leave without saving the proxy settings?', confirmLabel: "Don't save", danger: true });

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      const next = await httpApi.saveProxy({
        enabled: draft.enabled,
        url: draft.url.trim(),
        username: draft.username.trim(),
        ...(draft.password ? { password: draft.password } : draft.clearPassword ? { password: '' } : {}),
        bypass: draft.bypass.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean),
      });
      setSettings(next);
      setDraft(toDraft(next));
      setDirty(false);
      setSaved(true);
    } catch (reason) {
      setError(errorMessage(reason, 'The proxy settings could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame
      title="Proxy"
      subtitle="The proxy HTTP requests, WebSocket connections and OAuth token calls go through"
      icon={<ShieldCheck size={18} />}
      onClose={() => void leave().then((ok) => ok && onClose())}
      widthClass="max-w-[820px]"
      footer={
        <>
          {saved && <span className="mr-auto text-xs text-emerald-400">Saved.</span>}
          {!embedded && (
            <button type="button" onClick={() => void leave().then((ok) => ok && onClose())} className={secondaryButtonClass}>
              Close
            </button>
          )}
          <button type="button" disabled={busy || !draft || !dirty} onClick={() => void save()} className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      <div className="flex h-[min(460px,62vh)]">
        {!embedded && (
          <nav aria-label="Connection settings" className="w-52 shrink-0 overflow-auto border-r border-(--c-2b303b) bg-(--c-171b24) p-2">
            <CertificateViews view="proxy" onView={(view) => void leave().then((ok) => ok && onView(view))} />
            <p className="px-1 pt-1 text-[11px] leading-relaxed text-(--c-626b7a)">
              {settings?.enabled ? `On: ${settings.url}` : 'Requests go directly.'}
            </p>
          </nav>
        )}

        {draft ? (
          <div className="min-w-0 flex-1 space-y-4 overflow-auto p-5">
            <Toggle
              label="Use a proxy"
              hint="For networks where the internet is reached through a proxy server."
              checked={draft.enabled}
              onChange={(enabled) => update({ enabled })}
            />
            <div>
              <label className={labelClass} htmlFor="proxy-url">
                Proxy address
              </label>
              <input
                id="proxy-url"
                value={draft.url}
                onChange={(event) => update({ url: event.target.value })}
                placeholder="http://proxy.example.com:3128"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelClass} htmlFor="proxy-username">
                  User name
                </label>
                <input
                  id="proxy-username"
                  value={draft.username}
                  onChange={(event) => update({ username: event.target.value })}
                  placeholder="Leave empty if not needed"
                  autoComplete="off"
                  className={inputClass}
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="proxy-password">
                  Password
                </label>
                <input
                  id="proxy-password"
                  type="password"
                  value={draft.password}
                  onChange={(event) => update({ password: event.target.value, clearPassword: false })}
                  placeholder={settings?.hasPassword && !draft.clearPassword ? 'Saved; type to replace' : ''}
                  autoComplete="new-password"
                  className={inputClass}
                />
                {settings?.hasPassword && !draft.password && (
                  <button
                    type="button"
                    onClick={() => update({ clearPassword: !draft.clearPassword })}
                    className="mt-1 text-[11px] text-blue-400 hover:underline"
                  >
                    {draft.clearPassword ? 'Keep the saved password' : 'Remove the saved password'}
                  </button>
                )}
              </div>
            </div>
            <div>
              <label className={labelClass} htmlFor="proxy-bypass">
                Reach directly (no proxy)
              </label>
              <textarea
                id="proxy-bypass"
                value={draft.bypass}
                onChange={(event) => update({ bypass: event.target.value })}
                rows={4}
                spellCheck={false}
                placeholder={'localhost\n*.internal.example'}
                className={`${inputClass} resize-none font-mono`}
              />
              <p className="mt-1 text-[11px] text-(--c-626b7a)">
                One host per line. <span className="font-mono">*.example.com</span> covers example.com and its subdomains;{' '}
                <span className="font-mono">*</span> turns the proxy off for every host.
              </p>
            </div>
            {error && <p className="text-xs text-red-400">{error}</p>}
            <p className="text-xs leading-relaxed text-(--c-626b7a)">
              https requests go through a tunnel, so client certificates and trusted CAs still apply. The password is stored
              encrypted (the key is in the OS credential store). Proxies that need Windows (NTLM or Kerberos) sign-in are not
              supported.
            </p>
          </div>
        ) : (
          <div className="flex-1 p-5 text-xs text-(--c-858d9b)">{error ?? 'Loading…'}</div>
        )}
      </div>
    </DialogFrame>
  );
}
