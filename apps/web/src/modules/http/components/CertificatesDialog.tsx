import { useEffect, useRef, useState } from 'react';
import type { HttpClientCertificate, SaveHttpClientCertificatePayload } from '@tiger-developer-platform/contracts';
import DialogFrame from '../../../core/components/DialogFrame';
import { useSettingsEmbedding, useUnsavedQuestion } from '../../../core/components/settingsEmbedding';

import { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Segmented, Toggle } from '../../../core/components/settingsControls';
import { Plus, ShieldCheck, Trash2, Upload } from '../../../core/icons';
import { httpApi } from '../api';
import CertificateViews, { type CertificateView } from './CertificateViews';
import ProxyDialog from './ProxyDialog';
import TrustedCasDialog from './TrustedCasDialog';
import { confirmDialog } from '../../../core/lib/dialogs';

interface CertificatesDialogProps {
  onClose: () => void;
}

interface ClientCertificatesDialogProps extends CertificatesDialogProps {
  onView: (view: CertificateView) => void;
}

interface ChosenFile {
  name: string;
  /** PEM text, or base64 for a PFX file. */
  content: string;
}

interface Draft {
  /** null: not saved yet. */
  id: string | null;
  host: string;
  port: string;
  kind: 'pem' | 'pfx';
  enabled: boolean;
  /** New files; null keeps the saved ones. */
  cert: ChosenFile | null;
  key: ChosenFile | null;
  pfx: ChosenFile | null;
  /** Typed passphrase; empty keeps the saved one unless files are replaced. */
  passphrase: string;
}

const emptyDraft = (): Draft => ({
  id: null,
  host: '',
  port: '',
  kind: 'pem',
  enabled: true,
  cert: null,
  key: null,
  pfx: null,
  passphrase: '',
});

const toDraft = (certificate: HttpClientCertificate): Draft => ({
  ...emptyDraft(),
  id: certificate.id,
  host: certificate.host,
  port: certificate.port === null ? '' : String(certificate.port),
  kind: certificate.kind,
  enabled: certificate.enabled,
});

const readFile = async (file: File, binary: boolean): Promise<ChosenFile> => {
  if (!binary) return { name: file.name, content: await file.text() };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return { name: file.name, content: btoa(text) };
};

const isPast = (iso: string | null) => (iso ? new Date(iso).getTime() < Date.now() : false);

const formatDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'unknown';

/** A file chooser button showing the chosen or saved file name. */
function FilePicker({
  id,
  label,
  accept,
  binary,
  chosen,
  saved,
  onChoose,
}: {
  id: string;
  label: string;
  accept: string;
  binary: boolean;
  chosen: ChosenFile | null;
  /** Name of the saved file, null when none is saved. */
  saved: string | null;
  onChoose: (file: ChosenFile) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const name = chosen?.name ?? saved;
  return (
    <div>
      <label className={labelClass} htmlFor={id}>
        {label}
      </label>
      <div className="flex items-center gap-2">
        <button type="button" id={id} onClick={() => input.current?.click()} className={`${secondaryButtonClass} flex shrink-0 items-center gap-1.5 px-3! py-1.5!`}>
          <Upload size={13} />
          Choose file
        </button>
        <span className={`min-w-0 truncate text-xs ${name ? 'text-(--c-d5d8df)' : 'text-(--c-626b7a)'}`}>
          {chosen ? chosen.name : saved ? `${saved} (saved)` : 'No file chosen'}
        </span>
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void readFile(file, binary).then(onChoose);
        }}
      />
    </div>
  );
}

/** Client certificates (mutual TLS), trusted CA certificates and the proxy. */
export default function CertificatesDialog({ onClose, initialView = 'client' }: CertificatesDialogProps & { initialView?: CertificateView }) {
  const [view, setView] = useState<CertificateView>(initialView);
  if (view === 'proxy') return <ProxyDialog onView={setView} onClose={onClose} />;
  return view === 'client' ? <ClientCertificatesDialog onView={setView} onClose={onClose} /> : <TrustedCasDialog onView={setView} onClose={onClose} />;
}

/** Client certificates (mutual TLS), used for https requests to their host. */
function ClientCertificatesDialog({ onView, onClose }: ClientCertificatesDialogProps) {
  const [certificates, setCertificates] = useState<HttpClientCertificate[] | null>(null);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [dirty, setDirty] = useState(false);
  const embedded = useSettingsEmbedding() !== null;
  useUnsavedQuestion(dirty ? 'Discard the changes to this certificate?' : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void httpApi
      .certificates()
      .then((list) => {
        setCertificates(list);
        if (list[0]) setDraft(toDraft(list[0]));
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  const saved = certificates?.find((item) => item.id === draft.id) ?? null;
  const update = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    setError(null);
  };
  const leave = async () => !dirty || confirmDialog({ message: 'Discard the changes to this certificate?', confirmLabel: 'Discard', danger: true });
  const select = async (next: Draft) => {
    if (!(await leave())) return;
    setDraft(next);
    setDirty(false);
    setError(null);
  };

  const save = async () => {
    const port = draft.port.trim();
    if (port && !/^\d{1,5}$/.test(port)) {
      setError('The port must be a number, or empty for any port.');
      return;
    }
    const filesChanged = draft.kind === 'pem' ? Boolean(draft.cert || draft.key) : Boolean(draft.pfx);
    const payload: SaveHttpClientCertificatePayload = {
      host: draft.host,
      port: port ? Number(port) : null,
      kind: draft.kind,
      enabled: draft.enabled,
      ...(draft.cert && draft.kind === 'pem' ? { cert: draft.cert.content, certFileName: draft.cert.name } : {}),
      ...(draft.key && draft.kind === 'pem' ? { key: draft.key.content, keyFileName: draft.key.name } : {}),
      ...(draft.pfx && draft.kind === 'pfx' ? { pfxBase64: draft.pfx.content, pfxFileName: draft.pfx.name } : {}),
      // New files come with their own passphrase (or none); otherwise only a typed one replaces the saved one.
      ...(filesChanged || draft.passphrase ? { passphrase: draft.passphrase } : {}),
    };
    setBusy(true);
    try {
      const result = draft.id ? await httpApi.updateCertificate(draft.id, payload) : await httpApi.createCertificate(payload);
      setCertificates((list) => {
        const rest = (list ?? []).filter((item) => item.id !== result.id);
        return [...rest, result].sort((a, b) => a.host.localeCompare(b.host) || (a.port ?? 0) - (b.port ?? 0));
      });
      setDraft(toDraft(result));
      setDirty(false);
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!draft.id || !(await confirmDialog({ message: `Delete the certificate for ${draft.host}?`, confirmLabel: 'Delete', danger: true }))) return;
    setBusy(true);
    try {
      await httpApi.deleteCertificate(draft.id);
      const rest = (certificates ?? []).filter((item) => item.id !== draft.id);
      setCertificates(rest);
      setDraft(rest[0] ? toDraft(rest[0]) : emptyDraft());
      setDirty(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  };

  const sameKind = saved?.kind === draft.kind;
  const expired = isPast(saved?.validTo ?? null);

  return (
    <DialogFrame
      title="Certificates"
      subtitle="Sent to servers that ask for one (mutual TLS), by host"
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
              Delete certificate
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
        <nav aria-label="Certificates" className="w-52 shrink-0 space-y-0.5 overflow-auto border-r border-(--c-2b303b) bg-(--c-171b24) p-2">
          {!embedded && <CertificateViews view="client" onView={(next) => void leave().then((ok) => ok && onView(next))} />}
          {(certificates ?? []).map((certificate) => (
            <button
              key={certificate.id}
              type="button"
              aria-current={draft.id === certificate.id ? 'page' : undefined}
              onClick={() => select(toDraft(certificate))}
              className={`flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm ${
                draft.id === certificate.id ? 'bg-blue-500/10 text-blue-400' : 'text-(--c-aab1bd) hover:bg-(--c-252b36) hover:text-white'
              } ${certificate.enabled ? '' : 'opacity-60'}`}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {certificate.host}
                {certificate.port !== null && `:${certificate.port}`}
              </span>
            </button>
          ))}
          {draft.id === null && (
            <div className="truncate rounded-md bg-blue-500/10 px-3 py-2 font-mono text-xs text-blue-400">{draft.host || 'New certificate'}</div>
          )}
          <button
            type="button"
            onClick={() => select(emptyDraft())}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-(--c-858d9b) hover:bg-(--c-252b36) hover:text-white"
          >
            <Plus size={14} />
            Add certificate
          </button>
        </nav>

        <div className="min-w-0 flex-1 space-y-4 overflow-auto p-5">
          <div className="flex gap-3">
            <div className="min-w-0 flex-1">
              <label className={labelClass} htmlFor="certificate-host">
                Host
              </label>
              <input
                id="certificate-host"
                value={draft.host}
                onChange={(event) => update({ host: event.target.value })}
                placeholder="api.example.com or *.example.com"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />
            </div>
            <div className="w-28">
              <label className={labelClass} htmlFor="certificate-port">
                Port
              </label>
              <input
                id="certificate-port"
                value={draft.port}
                onChange={(event) => update({ port: event.target.value })}
                placeholder="Any"
                inputMode="numeric"
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>

          <Segmented
            label="Files"
            value={draft.kind}
            options={[
              ['pem', 'Certificate and key (PEM)'],
              ['pfx', 'PFX / P12'],
            ]}
            onChange={(kind) => update({ kind })}
          />

          {draft.kind === 'pem' ? (
            <div className="grid grid-cols-2 gap-3">
              <FilePicker
                id="certificate-cert"
                label="Certificate"
                accept=".pem,.crt,.cer"
                binary={false}
                chosen={draft.cert}
                saved={saved && sameKind ? (saved.certFileName ?? 'Saved file') : null}
                onChoose={(cert) => update({ cert })}
              />
              <FilePicker
                id="certificate-key"
                label="Private key"
                accept=".pem,.key"
                binary={false}
                chosen={draft.key}
                saved={saved && sameKind ? (saved.keyFileName ?? 'Saved file') : null}
                onChoose={(key) => update({ key })}
              />
            </div>
          ) : (
            <FilePicker
              id="certificate-pfx"
              label="PFX or P12 file"
              accept=".pfx,.p12"
              binary
              chosen={draft.pfx}
              saved={saved && sameKind ? (saved.pfxFileName ?? 'Saved file') : null}
              onChoose={(pfx) => update({ pfx })}
            />
          )}

          <div>
            <label className={labelClass} htmlFor="certificate-passphrase">
              Passphrase
            </label>
            <input
              id="certificate-passphrase"
              type="password"
              autoComplete="off"
              value={draft.passphrase}
              onChange={(event) => update({ passphrase: event.target.value })}
              placeholder={saved?.hasPassphrase && sameKind ? 'Saved (type to replace)' : 'If the key is protected'}
              className={inputClass}
            />
          </div>

          <Toggle label="Use this certificate" checked={draft.enabled} onChange={(enabled) => update({ enabled })} />

          {saved && sameKind && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-(--c-2b303b) bg-(--c-171b24) p-3 text-xs">
              <dt className="text-(--c-858d9b)">Subject</dt>
              <dd className="truncate font-mono text-(--c-d5d8df)">{saved.subject ?? 'unknown'}</dd>
              <dt className="text-(--c-858d9b)">Issuer</dt>
              <dd className="truncate font-mono text-(--c-d5d8df)">{saved.issuer ?? 'unknown'}</dd>
              <dt className="text-(--c-858d9b)">Expires</dt>
              <dd className={expired ? 'text-red-400' : 'text-(--c-d5d8df)'}>
                {formatDate(saved.validTo)}
                {expired && ' (expired)'}
              </dd>
            </dl>
          )}

          {error && <p className="text-xs text-red-400">{error}</p>}

          <p className="text-xs leading-relaxed text-(--c-626b7a)">
            The certificate is sent only over https to this host (a wildcard covers its subdomains), including after
            redirects; an exact host wins over a wildcard. Files and the passphrase are stored encrypted in the app, with
            the key in the OS credential store.
          </p>
        </div>
      </div>
    </DialogFrame>
  );
}
