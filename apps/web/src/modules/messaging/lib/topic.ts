import type { CreateMessagingDestinationPayload } from '@tiger-developer-platform/contracts';

export type OldMessages = 'default' | 'delete' | 'keep' | 'compact';

/** What the form of a new topic holds. Empty numbers are left to the broker. */
export interface TopicForm {
  name: string;
  partitions: string;
  replicas: string;
  old: OldMessages;
  after: string;
  unit: 'hours' | 'days';
  /** "name=value" lines. */
  extra: string;
}

export const emptyTopic = (name = ''): TopicForm => ({ name, partitions: '', replicas: '', old: 'default', after: '7', unit: 'days', extra: '' });

const HOUR = 3_600_000;

/** Throws an error with what is wrong. Lines win over the fields. */
export function topicPayload(form: TopicForm): CreateMessagingDestinationPayload {
  const properties = new Map<string, string>();
  if (form.old !== 'default') properties.set('cleanup.policy', form.old === 'compact' ? 'compact' : 'delete');
  if (form.old === 'keep') properties.set('retention.ms', '-1');
  if (form.old === 'delete') properties.set('retention.ms', String(Math.round(Number(form.after) * HOUR * (form.unit === 'days' ? 24 : 1))));
  for (const line of form.extra.split('\n').map((item) => item.trim())) {
    if (!line || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 1) throw new Error(`"${line}" is not a setting. Write it as name=value.`);
    properties.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return {
    name: form.name.trim(),
    partitions: form.partitions ? Number(form.partitions) : null,
    replicas: form.replicas ? Number(form.replicas) : null,
    properties: [...properties].map(([name, value]) => ({ name, value })),
  };
}
