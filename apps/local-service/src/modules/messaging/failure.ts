import type { MessagingFailure, MessagingHeader } from '@tiger-developer-platform/contracts';

/** Names such as orders.DLQ, orders-dlt, dead-letter.orders, orders_error and connect.errors. */
const DEAD_LETTER = /(^|[._-])(dlq|dlt|dead[._-]?letters?([._-]?(queue|topic))?|errors?)([._-]|$)/i;

export const looksLikeDeadLetter = (name: string) => DEAD_LETTER.test(name);

type Field = Exclude<keyof MessagingFailure, 'headers'>;

/** Headers that frameworks add to a message that failed: Spring Kafka, and Kafka Connect's error queue. */
const FIELDS: Record<string, Field> = {
  'kafka_dlt-original-topic': 'destination',
  'kafka_dlt-original-partition': 'partition',
  'kafka_dlt-original-offset': 'offset',
  'kafka_dlt-exception-cause-fqcn': 'type',
  'kafka_dlt-exception-fqcn': 'type',
  'kafka_dlt-exception-message': 'message',
  'kafka_dlt-exception-stacktrace': 'stack',
  '__connect.errors.topic': 'destination',
  '__connect.errors.partition': 'partition',
  '__connect.errors.offset': 'offset',
  '__connect.errors.exception.class.name': 'type',
  '__connect.errors.exception.message': 'message',
  '__connect.errors.exception.stacktrace': 'stack',
};
const PREFIXES = ['kafka_dlt-', '__connect.errors.'];
/** Names applications commonly choose themselves, compared without case and separators. */
const COMMON: Record<string, Field> = {
  originaltopic: 'destination',
  xoriginaltopic: 'destination',
  dlqoriginaltopic: 'destination',
  originalqueue: 'destination',
  xoriginalqueue: 'destination',
  originalpartition: 'partition',
  xoriginalpartition: 'partition',
  originaloffset: 'offset',
  xoriginaloffset: 'offset',
  exceptionmessage: 'message',
  xexceptionmessage: 'message',
  errormessage: 'message',
  xerrormessage: 'message',
  errorreason: 'message',
  exceptionclass: 'type',
  exceptiontype: 'type',
  errortype: 'type',
  exceptionstacktrace: 'stack',
  xexceptionstacktrace: 'stack',
  stacktrace: 'stack',
};

/** Spring writes the partition (4 bytes) and the offset (8 bytes) as binary numbers, others as text. */
function numberText({ value }: MessagingHeader): string | null {
  if (!value) return null;
  if (value.encoding === 'text' && /^\d+$/.test(value.data)) return value.data;
  const bytes = Buffer.from(value.data, value.encoding === 'text' ? 'utf8' : 'base64');
  if (bytes.length === 4) return String(bytes.readInt32BE());
  return bytes.length === 8 ? String(bytes.readBigInt64BE()) : null;
}

/** Why the message failed, if its headers tell it. */
export function failureOf(headers: MessagingHeader[]): MessagingFailure | null {
  const failure: MessagingFailure = { destination: null, partition: null, offset: null, type: null, message: null, stack: null, headers: [] };
  // The outer error only says that the listener failed; the cause is the one to show.
  const hasCause = headers.some((header) => header.name === 'kafka_dlt-exception-cause-fqcn');
  for (const header of headers) {
    const field = Object.hasOwn(FIELDS, header.name) ? FIELDS[header.name] : commonField(header.name);
    if (!field && !PREFIXES.some((prefix) => header.name.startsWith(prefix))) continue;
    if (!failure.headers.includes(header.name)) failure.headers.push(header.name);
    if (!field || (hasCause && header.name === 'kafka_dlt-exception-fqcn')) continue;
    // A message that failed more than once has a header more than once; the last one counts.
    if (field === 'partition' || field === 'offset') {
      const number = numberText(header);
      if (number === null) continue;
      if (field === 'partition') failure.partition = Number(number);
      else failure.offset = number;
    } else if (header.value?.encoding === 'text' && header.value.data) {
      failure[field] = header.value.data;
    }
  }
  return failure.destination || failure.message || failure.type || failure.stack ? failure : null;
}

function commonField(name: string): Field | null {
  const plain = name.toLowerCase().replace(/[^a-z]/g, '');
  return Object.hasOwn(COMMON, plain) ? COMMON[plain] : null;
}
