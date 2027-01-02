import type { ItemCollection, KafkaSettings, KafkaSignIn, MessagingConnection, MessagingSecrets, SaveMessagingConnectionPayload } from '@tiger-developer-platform/contracts';
import { useState, type ReactNode } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Toggle } from '../../../core/components/settingsControls';
import { CheckCircle2, Inbox, Loader2 } from '../../../core/icons';
import { ENVIRONMENT_ORDER, ENVIRONMENTS } from '../../../core/lib/environments';
import { readTextFile } from '../../../core/lib/textFile';
import { messagingApi } from '../api';

interface ConnectionDialogProps {
  /** The connection to change; null for a new one. */
  connection: MessagingConnection | null;
  collections: ItemCollection[];
  /** Where a new one goes. */
  collectionId: string | null;
  onSaved: (connection: MessagingConnection) => void;
  onClose: () => void;
}

const SIGN_INS: Array<[KafkaSignIn, string]> = [
  ['none', 'None'],
  ['plain', 'User and password (SASL PLAIN)'],
  ['scram-sha-256', 'SCRAM-SHA-256'],
  ['scram-sha-512', 'SCRAM-SHA-512'],
];

/** The form can be longer than the window; the result is at its end. */
const showResult = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

const NEW_KAFKA: KafkaSettings = { brokers: [], tls: false, verifyCertificate: true, ca: '', certificate: '', signIn: 'none', username: '' };

/** Creates or changes a connection. The fields of a system are a component of their own (`KafkaFields`). */
export default function ConnectionDialog({ connection, collections, collectionId, onSaved, onClose }: ConnectionDialogProps) {
  const [name, setName] = useState(connection?.name ?? '');
  const [collection, setCollection] = useState(connection ? connection.collectionId : collectionId);
  const [environment, setEnvironment] = useState(connection?.environment ?? null);
  const [readOnly, setReadOnly] = useState(connection?.readOnly ?? false);
  const [settings, setSettings] = useState<KafkaSettings>(connection?.settings ?? NEW_KAFKA);
  const [brokers, setBrokers] = useState((connection?.settings.brokers ?? []).join('\n'));
  /** Only what was typed: the others keep their saved values. */
  const [secrets, setSecrets] = useState<MessagingSecrets>({});
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const payload = (): SaveMessagingConnectionPayload => {
    const removed: MessagingSecrets = {};
    // What the chosen options do not use is not kept.
    if (settings.signIn === 'none') removed.password = '';
    if (!settings.tls || !settings.certificate) Object.assign(removed, { key: '', keyPassphrase: '' });
    return {
      name: name.trim() || brokers.split(/[\s,;]+/).find(Boolean) || 'Kafka',
      system: connection?.system ?? 'kafka',
      collectionId: collection,
      environment,
      readOnly,
      settings: { ...settings, brokers: brokers.split(/[\s,;]+/).filter(Boolean), ...(settings.tls ? {} : { ca: '', certificate: '' }) },
      secrets: { ...secrets, ...removed },
    };
  };
  const run = async (what: 'test' | 'save') => {
    setBusy(what);
    setResult(null);
    try {
      if (what === 'save') {
        onSaved(connection ? await messagingApi.update(connection.id, payload()) : await messagingApi.create(payload()));
        return;
      }
      const info = await messagingApi.test({ ...payload(), ...(connection ? { id: connection.id } : {}) });
      setResult({ ok: true, text: `Connected: ${info.summary}, ${info.destinations} topic${info.destinations === 1 ? '' : 's'}.` });
    } catch (error) {
      setResult({ ok: false, text: errorMessage(error, 'The connection failed.') });
    }
    setBusy(null);
  };

  return (
    <Modal
      title={connection ? 'Edit Connection' : 'New Messaging Connection'}
      subtitle="Apache Kafka, and services that speak its protocol"
      icon={<Inbox size={18} />}
      widthClass="max-w-[560px]"
      onClose={onClose}
      footer={
        <>
          <button type="button" disabled={busy !== null} onClick={() => void run('test')} className={`${secondaryButtonClass} mr-auto flex items-center gap-2 disabled:opacity-50`}>
            {busy === 'test' && <Loader2 size={13} className="animate-spin" />}
            Test Connection
          </button>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>Cancel</button>
          <button type="submit" form="messaging-connection" disabled={busy !== null} className={primaryButtonClass}>Save</button>
        </>
      }
    >
      <form
        id="messaging-connection"
        className="space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void run('save');
        }}
      >
        <div className="grid grid-cols-[minmax(0,1fr)_170px] gap-3">
          <Field id="messaging-name" label="Name">
            <input id="messaging-name" value={name} maxLength={100} autoFocus onChange={(event) => setName(event.target.value)} placeholder="Orders Kafka" className={inputClass} />
          </Field>
          <Field id="messaging-environment" label="Environment">
            <select id="messaging-environment" value={environment ?? ''} onChange={(event) => setEnvironment((event.target.value || null) as typeof environment)} className={inputClass}>
              <option value="">None</option>
              {ENVIRONMENT_ORDER.map((key) => <option key={key} value={key}>{ENVIRONMENTS[key].label}</option>)}
            </select>
          </Field>
        </div>
        {collections.length > 0 && (
          <Field id="messaging-collection" label="Collection">
            <select id="messaging-collection" value={collection ?? ''} onChange={(event) => setCollection(event.target.value || null)} className={inputClass}>
              <option value="">None</option>
              {collections.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
        )}
        <KafkaFields settings={settings} brokers={brokers} secrets={secrets} saved={connection?.savedSecrets ?? []} onBrokers={setBrokers} onChange={(patch) => setSettings((before) => ({ ...before, ...patch }))} onSecret={(key, value) => setSecrets((before) => ({ ...before, [key]: value }))} />
        <Toggle label="Read-only" hint="Messages can be looked at, but not sent." checked={readOnly} onChange={setReadOnly} />
        {result && (
          <p ref={showResult} role={result.ok ? 'status' : 'alert'} className={`flex items-start gap-2 whitespace-pre-wrap break-words rounded-md border px-3 py-2 text-xs leading-5 ${result.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-red-500/30 bg-red-500/10 text-red-300'}`}>
            {result.ok && <CheckCircle2 size={14} className="mt-0.5 shrink-0" />}
            <span className="min-w-0">{result.text}</span>
          </p>
        )}
      </form>
    </Modal>
  );
}

interface KafkaFieldsProps {
  settings: KafkaSettings;
  brokers: string;
  secrets: MessagingSecrets;
  /** Secrets that have a saved value. */
  saved: string[];
  onBrokers: (text: string) => void;
  onChange: (patch: Partial<KafkaSettings>) => void;
  onSecret: (name: string, value: string) => void;
}

function KafkaFields({ settings, brokers, secrets, saved, onBrokers, onChange, onSecret }: KafkaFieldsProps) {
  const secret = (name: string) => ({ value: secrets[name] ?? '', placeholder: saved.includes(name) ? 'Saved; type to replace it' : '' });
  return (
    <>
      <Field id="kafka-brokers" label="Brokers" hint="host:port, one in each line. One is enough to find the others.">
        <textarea id="kafka-brokers" value={brokers} rows={2} required spellCheck={false} onChange={(event) => onBrokers(event.target.value)} placeholder="kafka1.example.com:9092" className={`${inputClass} resize-y font-mono text-xs`} />
      </Field>
      <Field id="kafka-sign-in" label="Sign-in">
        <select id="kafka-sign-in" value={settings.signIn} onChange={(event) => onChange({ signIn: event.target.value as KafkaSignIn })} className={inputClass}>
          {SIGN_INS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>
      {settings.signIn !== 'none' && (
        <div className="grid grid-cols-2 gap-3">
          <Field id="kafka-user" label="User name">
            <input id="kafka-user" value={settings.username} required autoComplete="off" spellCheck={false} onChange={(event) => onChange({ username: event.target.value })} className={inputClass} />
          </Field>
          <Field id="kafka-password" label="Password">
            <input id="kafka-password" type="password" autoComplete="new-password" {...secret('password')} onChange={(event) => onSecret('password', event.target.value)} className={inputClass} />
          </Field>
        </div>
      )}
      <Toggle label="TLS" hint="Encrypts the connection (security.protocol SSL or SASL_SSL)." checked={settings.tls} onChange={(tls) => onChange({ tls })} />
      {settings.tls && (
        <div className="space-y-4 border-l-2 border-(--c-2b303b) pl-4">
          <Toggle label="Check the certificate" hint="Without it, the app cannot tell the broker from someone who pretends to be it." checked={settings.verifyCertificate} onChange={(verifyCertificate) => onChange({ verifyCertificate })} />
          <PemField id="kafka-ca" label="CA certificate" hint="Needed when the brokers' certificates are signed by a CA this computer does not trust." value={settings.ca} onChange={(ca) => onChange({ ca })} />
          <PemField id="kafka-certificate" label="Client certificate" hint="Needed when the brokers ask for one (mutual TLS)." value={settings.certificate} onChange={(certificate) => onChange({ certificate })} />
          {settings.certificate && (
            <>
              <PemField id="kafka-key" label="Private key of the client certificate" {...secret('key')} onChange={(key) => onSecret('key', key)} />
              <Field id="kafka-passphrase" label="Passphrase of the key">
                <input id="kafka-passphrase" type="password" autoComplete="new-password" {...secret('keyPassphrase')} onChange={(event) => onSecret('keyPassphrase', event.target.value)} className={inputClass} />
              </Field>
            </>
          )}
        </div>
      )}
    </>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {children}
      {hint && <p className="mt-1 text-[11px] text-(--c-737d8d)">{hint}</p>}
    </div>
  );
}

/** Text in PEM format: pasted, or read from a file. */
function PemField({ id, label, hint, value, placeholder, onChange }: { id: string; label: string; hint?: string; value: string; placeholder?: string; onChange: (text: string) => void }) {
  const [error, setError] = useState<string | null>(null);
  const read = async (file: File) => {
    try {
      onChange((await readTextFile(file)).text);
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'The file could not be read.'));
    }
  };
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label htmlFor={id} className={labelClass}>{label}</label>
        <label className="cursor-pointer text-[11px] text-blue-400 focus-within:underline hover:underline">
          From file…
          <input
            type="file"
            accept=".pem,.crt,.cer,.key"
            aria-label={`${label} from a file`}
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void read(file);
            }}
          />
        </label>
      </div>
      <textarea id={id} value={value} rows={3} spellCheck={false} onChange={(event) => onChange(event.target.value)} placeholder={placeholder || '-----BEGIN …-----'} className={`${inputClass} resize-y font-mono text-[11px]`} />
      {error ? <p role="alert" className="mt-1 text-[11px] text-red-300">{error}</p> : hint && <p className="mt-1 text-[11px] text-(--c-737d8d)">{hint}</p>}
    </div>
  );
}
