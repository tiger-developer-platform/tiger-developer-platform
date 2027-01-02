import type { MessagingData, MessagingFilter, MessagingHeader } from '@tiger-developer-platform/contracts';

/** More of a value is only sent when its message is opened. */
export const VALUE_LIMIT = 64 * 1024;

// ignoreBOM keeps the mark, so that text becomes the same bytes again.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// Control characters other than tab, line feed and carriage return are not text.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

/** Text if the bytes are readable text, otherwise base64. Both give the same bytes back in `toBytes`. */
export function toData(bytes: Uint8Array): MessagingData {
  try {
    const text = utf8.decode(bytes);
    if (!CONTROL.test(text)) return { encoding: 'text', data: text };
  } catch {
    // Not UTF-8.
  }
  return { encoding: 'base64', data: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') };
}

export const toBytes = (data: MessagingData): Buffer => Buffer.from(data.data, data.encoding === 'text' ? 'utf8' : 'base64');

/** The beginning of a long value, without half a character at its end. */
export function toCutData(bytes: Uint8Array, limit = VALUE_LIMIT): { data: MessagingData; cut: boolean } {
  if (bytes.byteLength <= limit) return { data: toData(bytes), cut: false };
  let end = limit;
  // 10xxxxxx goes on with a character; at most three of them follow its first byte.
  while (end > limit - 4 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return { data: toData(bytes.subarray(0, end)), cut: true };
}

/** A message as it came from the broker. */
export interface RawMessage {
  key: Uint8Array | null;
  value: Uint8Array | null;
  headers: Array<[name: Uint8Array | null, value: Uint8Array | null]>;
}

const textOf = (bytes: Uint8Array | null) => (bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8') : '');

export const toHeaders = (headers: RawMessage['headers']): MessagingHeader[] => headers.map(([name, value]) => ({ name: textOf(name), value: value ? toData(value) : null }));

/** Whether a message has the text, in whichever case; always true without a filter. */
export function matcher(filter: MessagingFilter | null): (message: RawMessage) => boolean {
  const wanted = filter?.text.toLowerCase();
  if (!filter || !wanted) return () => true;
  const has = (bytes: Uint8Array | null) => bytes !== null && textOf(bytes).toLowerCase().includes(wanted);
  return ({ key, value, headers }) =>
    ((filter.in === 'any' || filter.in === 'key') && has(key)) ||
    ((filter.in === 'any' || filter.in === 'value') && has(value)) ||
    ((filter.in === 'any' || filter.in === 'headers') && headers.some(([name, content]) => has(name) || has(content)));
}
