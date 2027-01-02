import type { MessageToSend, MessagingData, MessagingMessage } from '@tiger-developer-platform/contracts';

/** Null: no value at all, which is something else than an empty text. */
export type DraftEncoding = 'text' | 'base64' | 'null';

export interface DraftHeader {
  id: string;
  name: string;
  value: string;
  encoding: DraftEncoding;
}

/** A message as it is being written. */
export interface MessageDraft {
  destination: string;
  /** Empty: chosen by the key. */
  partition: string;
  key: string;
  keyEncoding: DraftEncoding;
  value: string;
  valueEncoding: DraftEncoding;
  headers: DraftHeader[];
}

export const emptyDraft = (destination = ''): MessageDraft => ({ destination, partition: '', key: '', keyEncoding: 'null', value: '', valueEncoding: 'text', headers: [] });

export const newHeader = (name = '', data: MessagingData | null = { encoding: 'text', data: '' }): DraftHeader => ({ id: crypto.randomUUID(), name, value: data?.data ?? '', encoding: data?.encoding ?? 'null' });

/** The message to edit and send again. Without what the failing application added, if `clean`. */
export function draftOf(message: MessagingMessage, destination: string, clean: boolean): MessageDraft {
  const added = clean ? (message.failure?.headers ?? []) : [];
  return {
    destination,
    partition: '',
    key: message.key?.data ?? '',
    keyEncoding: message.key?.encoding ?? 'null',
    value: message.value?.data ?? '',
    valueEncoding: message.value?.encoding ?? 'null',
    headers: message.headers.filter((header) => !added.includes(header.name)).map((header) => newHeader(header.name, header.value)),
  };
}

/** The message as it was before it failed, to go back to where it came from. */
export const messageToSendBack = (message: MessagingMessage): MessageToSend => ({
  key: message.key,
  value: message.value,
  headers: message.headers.filter((header) => !message.failure?.headers.includes(header.name)),
  partition: null,
});

const dataOf = (value: string, encoding: DraftEncoding): MessagingData | null => (encoding === 'null' ? null : { encoding, data: encoding === 'base64' ? value.replace(/\s+/g, '') : value });

/** What is wrong with the draft; null when it can be sent. */
export function draftProblem(draft: MessageDraft): string | null {
  if (!draft.destination.trim()) return 'Choose where to send the message.';
  if (draft.partition.trim() && !/^\d{1,6}$/.test(draft.partition.trim())) return 'The partition is a whole number.';
  const invalid = (value: string, encoding: DraftEncoding) => encoding === 'base64' && !isBase64(value);
  if (invalid(draft.key, draft.keyEncoding)) return 'The key is not valid base64.';
  if (invalid(draft.value, draft.valueEncoding)) return 'The value is not valid base64.';
  for (const header of draft.headers) {
    if (!header.name && (header.value || header.encoding === 'null')) return 'A header has no name.';
    if (invalid(header.value, header.encoding)) return `The header "${header.name}" is not valid base64.`;
  }
  return null;
}

function isBase64(value: string): boolean {
  try {
    atob(value);
    return true;
  } catch {
    return false;
  }
}

export const toMessage = (draft: MessageDraft): MessageToSend => ({
  key: dataOf(draft.key, draft.keyEncoding),
  value: dataOf(draft.value, draft.valueEncoding),
  // A row without a name is one that was not filled in.
  headers: draft.headers.filter((header) => header.name).map((header) => ({ name: header.name, value: dataOf(header.value, header.encoding) })),
  partition: draft.partition.trim() ? Number(draft.partition.trim()) : null,
});

const sizeOf = (message: MessageToSend) => (message.value?.data.length ?? 0) + (message.key?.data.length ?? 0) + message.headers.reduce((sum, header) => sum + header.name.length + (header.value?.data.length ?? 0), 0);

/** Splits messages into requests the service takes. */
export function inParts(messages: MessageToSend[], maxCount = 500, maxSize = 4_000_000): MessageToSend[][] {
  const parts: MessageToSend[][] = [];
  let size = 0;
  for (const message of messages) {
    const own = sizeOf(message);
    const part = parts.at(-1);
    if (!part || part.length >= maxCount || size + own > maxSize) {
      parts.push([message]);
      size = own;
    } else {
      part.push(message);
      size += own;
    }
  }
  return parts;
}
