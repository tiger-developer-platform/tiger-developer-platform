import type { CreateMessagingDestinationPayload, MessagingConnection } from '@tiger-developer-platform/contracts';
import { useState, type ReactNode } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { ChevronDown, ChevronRight, Loader2, MessageSquareText } from '../../../core/icons';
import { ENVIRONMENTS } from '../../../core/lib/environments';
import { emptyTopic, topicPayload, type OldMessages, type TopicForm } from '../lib/topic';

interface NewTopicDialogProps {
  connection: MessagingConnection;
  /** Filled in at first. */
  name: string;
  /** Rejects when the topic was not created. */
  onCreate: (payload: CreateMessagingDestinationPayload) => Promise<void>;
  onClose: () => void;
}

const OLD_MESSAGES: Array<[OldMessages, string]> = [
  ['default', 'As the broker is set up'],
  ['delete', 'Delete after some time'],
  ['keep', 'Keep for ever'],
  ['compact', 'Keep the latest of each key (compacted)'],
];

/** Creates a topic of Kafka. */
export default function NewTopicDialog({ connection, name, onCreate, onClose }: NewTopicDialogProps) {
  const [form, setForm] = useState<TopicForm>(() => emptyTopic(name));
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = (patch: Partial<TopicForm>) => setForm((before) => ({ ...before, ...patch }));
  const environment = connection.environment && ENVIRONMENTS[connection.environment];

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await onCreate(topicPayload(form));
    } catch (failure) {
      setError(errorMessage(failure, 'The topic could not be created.'));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="New Topic"
      subtitle={environment ? `${connection.name} (${environment.label})` : connection.name}
      icon={<MessageSquareText size={18} />}
      widthClass="max-w-[520px]"
      onClose={onClose}
      footer={
        <>
          {error && <p role="alert" className="mr-auto min-w-0 whitespace-pre-wrap break-words text-left text-xs text-red-300">{error}</p>}
          <button type="button" onClick={onClose} className={secondaryButtonClass}>Cancel</button>
          <button type="submit" form="new-topic" disabled={busy} className={`${primaryButtonClass} flex items-center gap-2 whitespace-nowrap`}>
            {busy && <Loader2 size={13} className="animate-spin" />}
            {connection.environment === 'production' ? 'Create in Production' : 'Create'}
          </button>
        </>
      }
    >
      <form
        id="new-topic"
        className="space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <Field id="topic-name" label="Name" hint="Letters a to z, digits, dots, hyphens and underscores. It cannot be changed later.">
          <input id="topic-name" value={form.name} required autoFocus maxLength={249} pattern="\s*[A-Za-z0-9._\-]+\s*" title="Letters a to z, digits, dots, hyphens and underscores" spellCheck={false} autoCapitalize="off" onChange={(event) => change({ name: event.target.value })} placeholder="orders" className={`${inputClass} font-mono`} />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field id="topic-partitions" label="Partitions" hint="How many consumers of a group can read at once.">
            <input id="topic-partitions" type="number" min={1} max={100_000} value={form.partitions} onChange={(event) => change({ partitions: event.target.value })} placeholder="Broker's default" className={inputClass} />
          </Field>
          <Field id="topic-replicas" label="Copies (replication factor)" hint="Not more than there are brokers.">
            <input id="topic-replicas" type="number" min={1} max={1000} value={form.replicas} onChange={(event) => change({ replicas: event.target.value })} placeholder="Broker's default" className={inputClass} />
          </Field>
        </div>
        <Field id="topic-old" label="Old messages">
          <div className="flex gap-2">
            <select id="topic-old" value={form.old} onChange={(event) => change({ old: event.target.value as OldMessages })} className={`${inputClass} min-w-0 flex-1`}>
              {OLD_MESSAGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            {form.old === 'delete' && (
              <>
                <input aria-label="Delete after" type="number" min={1} max={100_000} required value={form.after} onChange={(event) => change({ after: event.target.value })} className={`${inputClass} !w-20`} />
                <select aria-label="Unit" value={form.unit} onChange={(event) => change({ unit: event.target.value as TopicForm['unit'] })} className={`${inputClass} !w-24`}>
                  <option value="hours">hours</option>
                  <option value="days">days</option>
                </select>
              </>
            )}
          </div>
        </Field>
        <div>
          <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="flex items-center gap-1 text-xs font-medium text-(--c-aab1bd) hover:text-white">
            {more ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            More settings
          </button>
          {more && (
            <div className="mt-3">
              <Field id="topic-extra" label="Topic settings" hint="One name=value on each line, with the names of Kafka. They win over the choices above.">
                <textarea id="topic-extra" rows={4} value={form.extra} spellCheck={false} onChange={(event) => change({ extra: event.target.value })} placeholder={'max.message.bytes=2000000\nmin.insync.replicas=2'} className={`${inputClass} !h-auto py-2 font-mono text-xs`} />
              </Field>
            </div>
          )}
        </div>
      </form>
    </Modal>
  );
}

const Field = ({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) => (
  <div>
    <label htmlFor={id} className={labelClass}>{label}</label>
    {children}
    {hint && <p className="mt-1 text-[11px] leading-4 text-(--c-737d8d)">{hint}</p>}
  </div>
);
