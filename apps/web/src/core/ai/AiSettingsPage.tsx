import { useEffect, useState } from 'react';
import type { AiModel, AiProviderId, AiSettings, SaveAiSettingsPayload } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../api/client';
import DialogFrame from '../components/DialogFrame';
import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../components/Modal';
import { hintClass, Toggle } from '../components/settingsControls';
import { useUnsavedQuestion } from '../components/settingsEmbedding';
import { Sparkles } from '../icons';
import { notifyDataChanged } from '../lib/dataChanges';
import { aiApi } from './api';
import CopilotSetup from './CopilotSetup';
import ModelField from './ModelField';

interface Draft {
  enabled: boolean;
  provider: AiProviderId;
  model: string;
  baseUrl: string;
  sendBodies: boolean;
  confirmSend: boolean;
  /** Typed key; empty keeps the saved one unless `clearKey`. */
  apiKey: string;
  clearKey: boolean;
}

/** The part of the draft that belongs to a provider, as saved. */
const providerDraft = ({ providers }: AiSettings, id: AiProviderId) => {
  const { model, baseUrl } = providers.find((provider) => provider.id === id)!;
  return { provider: id, model, baseUrl, apiKey: '', clearKey: false };
};

const toDraft = (settings: AiSettings): Draft => ({
  enabled: settings.enabled,
  sendBodies: settings.sendBodies,
  confirmSend: settings.confirmSend,
  ...providerDraft(settings, settings.provider),
});

const toPayload = ({ enabled, provider, model, baseUrl, sendBodies, confirmSend, apiKey, clearKey }: Draft): SaveAiSettingsPayload => ({
  enabled,
  provider,
  model: model.trim(),
  baseUrl,
  sendBodies,
  confirmSend,
  ...(apiKey.trim() ? { apiKey: apiKey.trim() } : clearKey ? { apiKey: '' } : {}),
});

const originOf = (url: string) => {
  try {
    return new URL(url.trim());
  } catch {
    return null;
  }
};

const isLocal = (url: URL) => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);

/** Settings page of the AI features: the provider, the user's own API key, the model and what is shared. */
export default function AiSettingsPage() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<'save' | 'test' | 'models' | null>(null);
  /** Models read from the provider in the draft (null: not read yet). */
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  useUnsavedQuestion(dirty ? 'Discard the changes to the AI settings?' : null);

  useEffect(() => {
    let current = true;
    aiApi
      .settings()
      .then((next) => {
        if (!current) return;
        setSettings(next);
        setDraft(toDraft(next));
      })
      .catch((reason: unknown) => current && setMessage({ error: true, text: errorMessage(reason, 'The AI settings could not be read.') }));
    return () => {
      current = false;
    };
  }, []);

  const update = (patch: Partial<Draft>) => {
    setDraft((previous) => (previous ? { ...previous, ...patch } : previous));
    setDirty(true);
    setMessage(null);
  };

  const run = async (kind: 'save' | 'test' | 'models') => {
    if (!draft) return;
    setBusy(kind);
    setMessage(null);
    try {
      if (kind === 'test') {
        await aiApi.test(toPayload(draft));
        setMessage({ error: false, text: 'The connection works and the model is available.' });
      } else if (kind === 'models') {
        setModels(await aiApi.models(toPayload(draft)));
      } else {
        const next = await aiApi.saveSettings(toPayload(draft));
        setSettings(next);
        setDraft(toDraft(next));
        setDirty(false);
        setMessage({ error: false, text: 'Saved.' });
        notifyDataChanged('ai:settings');
      }
    } catch (reason) {
      const failures = { test: 'The connection could not be checked.', models: 'The models could not be read.', save: 'The AI settings could not be saved.' };
      setMessage({ error: true, text: errorMessage(reason, failures[kind]) });
    } finally {
      setBusy(null);
    }
  };

  const [copilotReady, setCopilotReady] = useState(false);
  const provider = settings?.providers.find((item) => item.id === draft?.provider);
  const url = originOf(draft?.baseUrl ?? '');
  // The service forgets a key when the address moves to another server.
  const keySaved = Boolean(provider?.hasKey) && url?.origin === originOf(provider?.baseUrl ?? '')?.origin;
  const hasKey = Boolean(draft?.apiKey.trim()) || (keySaved && !draft?.clearKey);
  const canCall = busy === null && (provider?.needsSignIn ? copilotReady : Boolean(url) && (hasKey || !provider?.needsKey));

  return (
    <DialogFrame
      title="AI assistance"
      subtitle="For AI Chat, and Fix with AI, which explains failed HTTP requests and proposes changes"
      icon={<Sparkles size={18} />}
      onClose={() => undefined}
      footer={
        <>
          <button type="button" disabled={!canCall || !draft?.model.trim()} onClick={() => void run('test')} className={`${secondaryButtonClass} disabled:opacity-50`}>
            {busy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
          <button type="button" disabled={busy !== null || !dirty} onClick={() => void run('save')} className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      {draft && settings && provider ? (
        <div className="flex min-h-0 flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-auto p-5">
            <Toggle
              label="Turn on AI assistance"
              hint="Uses the provider you choose, with your own account. Nothing is sent before you turn this on and press a button."
              checked={draft.enabled}
              onChange={(enabled) => update({ enabled })}
            />
            <div>
              <label className={labelClass} htmlFor="ai-provider">
                Provider
              </label>
              <select
                id="ai-provider"
                value={draft.provider}
                disabled={busy !== null}
                onChange={(event) => {
                  setModels(null);
                  update(providerDraft(settings, event.target.value as AiProviderId));
                }}
                className={inputClass}
              >
                {settings.providers.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                    {item.hasKey ? ' (key saved)' : ''}
                  </option>
                ))}
              </select>
              {provider.id === 'ollama' && (
                <p className={hintClass}>
                  Runs on your computer, so nothing leaves it. Set the context length in Ollama to 16K or more: with less, it cuts off long requests without
                  saying so.
                </p>
              )}
              {provider.id === 'custom' && <p className={hintClass}>Any server with the OpenAI chat completions API, such as LM Studio, vLLM or a company gateway.</p>}
            </div>
            {provider.editableUrl && (
              <div>
                <label className={labelClass} htmlFor="ai-url">
                  Address
                </label>
                <input
                  id="ai-url"
                  value={draft.baseUrl}
                  onChange={(event) => {
                    setModels(null);
                    update({ baseUrl: event.target.value });
                  }}
                  placeholder="http://localhost:1234/v1"
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                />
                {url?.protocol === 'http:' && !isLocal(url) && (
                  <p className="mt-1.5 text-[11px] text-amber-300">This address is not encrypted: others on the network can read the key and the requests.</p>
                )}
              </div>
            )}
            {!provider.needsSignIn && (
              <div>
                <label className={labelClass} htmlFor="ai-key">
                  API key{provider.needsKey ? '' : ' (if the server needs one)'}
                </label>
                <input
                  id="ai-key"
                  type="password"
                  value={draft.apiKey}
                  onChange={(event) => update({ apiKey: event.target.value, clearKey: false })}
                  placeholder={keySaved && !draft.clearKey ? 'Saved; type to replace' : ''}
                  autoComplete="off"
                  className={`${inputClass} font-mono`}
                />
                {keySaved && !draft.apiKey && (
                  <button
                    type="button"
                    onClick={() => update(draft.clearKey ? { clearKey: false } : { clearKey: true, ...(provider.needsKey ? { enabled: false } : {}) })}
                    className="mt-1 text-[11px] text-blue-400 hover:underline"
                  >
                    {draft.clearKey ? 'Keep the saved key' : 'Remove the saved key'}
                  </button>
                )}
                <p className={hintClass}>
                  {provider.keyUrl && `Create a key at ${new URL(provider.keyUrl).host}. The provider bills its use to your account there; set a spend limit if it has one. `}
                  Keys are kept in the OS credential store, one for each provider.
                </p>
              </div>
            )}
            {provider.needsSignIn && <CopilotSetup onReady={setCopilotReady} />}
            <ModelField
              key={draft.provider}
              value={draft.model}
              choices={provider.models}
              models={models}
              loading={busy === 'models'}
              canLoad={canCall}
              hint={provider.needsSignIn ? 'Sign in first to see the models of your plan.' : 'Enter the key first to see the models.'}
              onLoad={() => void run('models')}
              onChange={(model) => update({ model })}
            />
            <Toggle
              label="Show what will be sent before Fix with AI"
              hint="Each analysis starts with the exact text and waits for you to send it."
              checked={draft.confirmSend}
              onChange={(confirmSend) => update({ confirmSend })}
            />
            <Toggle
              label="Include request and response bodies"
              hint="They often show the cause, but can hold personal data. When off, only their size is sent, and the AI cannot propose a new body."
              checked={draft.sendBodies}
              onChange={(sendBodies) => update({ sendBodies })}
            />
            <p className="text-xs leading-relaxed text-(--c-626b7a)">
              Tokens, passwords, API keys, cookies and secret variables of HTTP requests are replaced with placeholders before they are sent. A secret in a field with an
              ordinary name is not recognized, and what you type or attach in a chat (SQL, table structures) is sent as it is. How long a provider keeps the text, and whether it trains on it, depends on its terms; free plans often allow training. Calls use the HTTP
              client's proxy and trusted CAs.
            </p>
          </div>
          {/* Below the scrolled part, so it is in view however far that is scrolled. */}
          {message && (
            <p role="status" className={`shrink-0 border-t border-(--c-252a33) px-5 py-2 text-xs ${message.error ? 'text-red-400' : 'text-emerald-400'}`}>
              {message.text}
            </p>
          )}
        </div>
      ) : (
        <div className="p-5 text-xs text-(--c-858d9b)">{message?.text ?? 'Loading…'}</div>
      )}
    </DialogFrame>
  );
}
