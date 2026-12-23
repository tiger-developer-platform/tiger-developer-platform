import { useEffect, useRef, useState } from 'react';
import type { HttpCaCertificate, SaveHttpCaCertificatePayload } from '@tiger-developer-platform/contracts';
import DialogFrame from '../../../core/components/DialogFrame';
import { useSettingsEmbedding, useUnsavedQuestion } from '../../../core/components/settingsEmbedding';

import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Toggle } from '../../../core/components/settingsControls';
import { Plus, ShieldCheck, Trash2, Upload } from '../../../core/icons';
import { httpApi } from '../api';
import CertificateViews, { type CertificateView } from './CertificateViews';
import { confirmDialog } from '../../../core/lib/dialogs';

interface TrustedCasDialogProps {
  onView: (view: CertificateView) => void;
  onClose: () => void;
}

interface ChosenFile {
  name: string;
  /** PEM text, or base64 of a DER file. */
  pem?: string;
  derBase64?: string;
}

interface Draft {
  id: string | null;
  name: string;
  enabled: boolean;
  /** A new file; null keeps the saved one. */
  file: ChosenFile | null;
}

const emptyDraft = (): Draft => ({ id: null, name: '', enabled: true, file: null });
const toDraft = (ca: HttpCaCertificate): Draft => ({ id: ca.id, name: ca.name, enabled: ca.enabled, file: null });

/** PEM files are sent as text, anything else (DER .cer/.crt) as base64. */
const readFile = async (file: File): Promise<ChosenFile> => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  if (text.includes('-----BEGIN CERTIFICATE-----')) return { name: file.name, pem: text };
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return { name: file.name, derBase64: btoa(binary) };
};

const isPast = (iso: string | null) => (iso ? new Date(iso).getTime() < Date.now() : false);

const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'unknown';

/** CA certificates trusted for https requests, on top of the built-in roots. */
export default function TrustedCasDialog({ onView, onClose }: TrustedCasDialogProps) {
  const [cas, setCas] = useState<HttpCaCertificate[] | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [dirty, setDirty] = useState(false);
  const embedded = useSettingsEmbedding() !== null;
  useUnsavedQuestion(dirty ? 'Discard the changes to this CA certificate?' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void httpApi
      .caCertificates()
      .then((list) => {
        setCas(list);
        if (list[0]) setDraft(toDraft(list[0]));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const saved = cas?.find((item) => item.id === draft.id) ?? null;
  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    setError(null);
  };
  const leave = async () => !dirty || confirmDialog({ message: 'Discard the changes to this CA certificate?', confirmLabel: 'Discard', danger: true });
  const select = async (next: Draft) => {
    if (!(await leave())) return;
    setDraft(next);
    setDirty(false);
    setError(null);
  };

  const save = async () => {
    const payload: SaveHttpCaCertificatePayload = {
      name: draft.name,
      enabled: draft.enabled,
      ...(draft.file ? { fileName: draft.file.name, pem: draft.file.pem, derBase64: draft.file.derBase64 } : {}),
    };
    setBusy(true);
    try {
      const result = draft.id ? await httpApi.updateCaCertificate(draft.id, payload) : await httpApi.createCaCertificate(payload);
      setCas((list) => [...(list ?? []).filter((item) => item.id !== result.id), result].sort((a, b) => a.name.localeCompare(b.name)));
      setDraft(toDraft(result));
      setDirty(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!draft.id || !(await confirmDialog({ message: `Delete the CA certificate "${draft.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    setBusy(true);
    try {
      await httpApi.deleteCaCertificate(draft.id);
      const rest = (cas ?? []).filter((item) => item.id !== draft.id);
      setCas(rest);
      setDraft(rest[0] ? toDraft(rest[0]) : emptyDraft());
      setDirty(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const fileLabel = draft.file ? draft.file.name : saved ? `${saved.fileName ?? 'Saved file'} (saved)` : 'No file chosen';
  const expired = isPast(saved?.validTo ?? null);

  return (
    <DialogFrame
      title="Certificates"
      subtitle="CA certificates trusted for https requests, on top of the built-in ones"
      icon={<ShieldCheck size={18} />}
      onClose={() => {
        if (!dirty) onClose();
        else void confirmDialog({ message: 'Close without saving the changes?', confirmLabel: "Don't save", danger: true }).then((ok) => ok && onClose());
      }}
      widthClass="max-w-[820px]"
      footer={
        <>
          {draft.id && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void remove()}
              className="mr-auto flex items-center gap-1.5 text-xs text-(--c-858d9b) hover:text-red-400"
            >
              <Trash2 size={13} />
              Delete CA certificate
            </button>
          )}
          {!embedded && (
            <button type="button" onClick={onClose} className={secondaryButtonClass}>
              Close
            </button>
          )}
          <button type="button" disabled={busy || (!dirty && draft.id !== null)} onClick={() => void save()} className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      <div className="flex h-[min(460px,62vh)]">
        <nav aria-label="CA certificates" className="w-52 shrink-0 space-y-0.5 overflow-auto border-r border-(--c-2b303b) bg-(--c-171b24) p-2">
          {!embedded && <CertificateViews view="ca" onView={(view) => void leave().then((ok) => ok && onView(view))} />}
          {(cas ?? []).map((ca) => (
            <button
              key={ca.id}
              type="button"
              aria-current={draft.id === ca.id ? 'page' : undefined}
              onClick={() => select(toDraft(ca))}
              className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${
                draft.id === ca.id ? 'bg-blue-500/10 text-blue-400' : 'text-(--c-aab1bd) hover:bg-(--c-252b36) hover:text-white'
              } ${ca.enabled ? '' : 'opacity-60'}`}
            >
              <span className="min-w-0 flex-1 truncate">{ca.name}</span>
            </button>
          ))}
          {draft.id === null && (
            <div className="truncate rounded-md bg-blue-500/10 px-3 py-2 text-sm text-blue-400">{draft.name || 'New CA certificate'}</div>
          )}
          <button
            type="button"
            onClick={() => select(emptyDraft())}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-(--c-858d9b) hover:bg-(--c-252b36) hover:text-white"
          >
            <Plus size={14} />
            Add CA certificate
          </button>
        </nav>

        <div className="min-w-0 flex-1 space-y-4 overflow-auto p-5">
          <div>
            <label className={labelClass} htmlFor="ca-name">
              Name
            </label>
            <input
              id="ca-name"
              value={draft.name}
              onChange={(event) => update({ name: event.target.value })}
              placeholder="Company root CA"
              className={inputClass}
            />
          </div>

          <div>
            <label className={labelClass} htmlFor="ca-file">
              Certificate file
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                id="ca-file"
                onClick={() => input.current?.click()}
                className={`${secondaryButtonClass} flex shrink-0 items-center gap-1.5 px-3! py-1.5!`}
              >
                <Upload size={13} />
                Choose file
              </button>
              <span className={`min-w-0 truncate text-xs ${draft.file || saved ? 'text-(--c-d5d8df)' : 'text-(--c-626b7a)'}`}>{fileLabel}</span>
            </div>
            <input
              ref={input}
              type="file"
              accept=".pem,.crt,.cer,.der"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) {
                  void readFile(file).then((chosen) =>
                    update({ file: chosen, ...(draft.name ? {} : { name: file.name.replace(/\.[^.]+$/, '') }) }),
                  );
                }
              }}
            />
            <p className="mt-1.5 text-xs text-(--c-626b7a)">PEM (one or more certificates) or DER.</p>
          </div>

          <Toggle label="Trust this certificate" checked={draft.enabled} onChange={(enabled) => update({ enabled })} />

          {saved && !draft.file && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-(--c-2b303b) bg-(--c-171b24) p-3 text-xs">
              <dt className="text-(--c-858d9b)">Subject</dt>
              <dd className="truncate font-mono text-(--c-d5d8df)">{saved.subject ?? 'unknown'}</dd>
              <dt className="text-(--c-858d9b)">Issuer</dt>
              <dd className="truncate font-mono text-(--c-d5d8df)">{saved.issuer ?? 'unknown'}</dd>
              {saved.count > 1 && (
                <>
                  <dt className="text-(--c-858d9b)">Certificates</dt>
                  <dd className="text-(--c-d5d8df)">{saved.count}</dd>
                </>
              )}
              <dt className="text-(--c-858d9b)">Expires</dt>
              <dd className={expired ? 'text-red-400' : 'text-(--c-d5d8df)'}>
                {formatDate(saved.validTo)}
                {expired && ' (expired)'}
              </dd>
            </dl>
          )}

          {error && <p className="text-xs text-red-400">{error}</p>}

          <p className="text-xs leading-relaxed text-(--c-626b7a)">
            Servers whose certificates are signed by these CAs (or self-signed certificates added here) are trusted for all
            https requests and OAuth token calls, with full checks kept, unlike "Accept any certificate". CAs installed on this computer are already trusted.
          </p>
        </div>
      </div>
    </DialogFrame>
  );
}
