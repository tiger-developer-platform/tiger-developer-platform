import type { ProgramCallResponse, ProgramField, ProgramMessage, ProgramOutput, ProgramValue } from '@tiger-developer-platform/contracts';

/** Helpers of the IBM i program call tab: entered values, the answer and its errors. */

export type Values = Record<string, unknown>;
export type ValuePath = Array<string | number>;

/** "customer.lines[2].amount": entries are counted from 1, as in the service's errors. */
export const pathText = (path: ValuePath) =>
  path.reduce<string>((text, part) => (typeof part === 'number' ? `${text}[${part + 1}]` : text ? `${text}.${part}` : part), '');

export function valueAt(values: Values, path: ValuePath): unknown {
  return path.reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Record<string | number, unknown>)[part] : undefined), values);
}

/** A copy of the values with one changed. */
export function withValue(values: Values, path: ValuePath, value: unknown): Values {
  const set = (at: unknown, [part, ...rest]: ValuePath): unknown => {
    const next = rest.length ? set((at as Record<string | number, unknown> | undefined)?.[part], rest) : value;
    if (typeof part === 'number') {
      const list = Array.isArray(at) ? [...(at as unknown[])] : [];
      list[part] = next;
      return list;
    }
    return { ...(at && typeof at === 'object' && !Array.isArray(at) ? at : {}), [part]: next };
  };
  return set(values, path) as Values;
}

export const isArrayField = (field: ProgramField) => field.count !== null || field.countFrom !== null;

/** Library names separated by spaces or commas. */
export const libraryNames = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

export const isUnreadable = (value: ProgramValue): value is Exclude<ProgramValue, string> => typeof value !== 'string';

export const valueText = (value: ProgramValue) => (isUnreadable(value) ? value.hex : value);

/** The first places with a value that cannot be read, such as "row 51, sotu126: 40 40". */
export function unreadablePlaces(outputs: ProgramOutput[], limit = 5): string[] {
  const places: string[] = [];
  const visit = (output: ProgramOutput, prefix: string) => {
    if (places.length >= limit) return;
    const name = prefix + output.name;
    if (output.kind === 'struct') output.children.forEach((child) => visit(child, `${name}.`));
    else if (output.kind === 'value') {
      if (isUnreadable(output.value)) places.push(`${name}: ${output.value.hex}`);
    } else {
      for (const row of output.rows) {
        if (row.empty) continue;
        row.cells.forEach((cell, index) => {
          if (isUnreadable(cell) && places.length < limit) places.push(`${name}, row ${row.row}, ${output.columns[index].name}: ${cell.hex}`);
        });
      }
    }
  };
  outputs.forEach((output) => visit(output, ''));
  return places;
}

/** What frequent messages usually mean. */
const MEANINGS: Record<string, string> = {
  CPF2110: 'A library is not on the system, or its name is misspelled.',
  CPF9801: 'An object the program uses was not found. Check the library list.',
  CPF9802: 'The user has no authority to an object.',
  CPF9803: 'Another job holds an object the program needs.',
  CPF9810: 'A library was not found.',
  CPF9811: 'A program was not found. Check its library and the library list.',
  CPF9812: 'A file was not found. Check the library list.',
  CPF9820: 'The user has no authority to a library.',
  CPF4101: 'A file was not found. Check the library list.',
  CPF4131: 'A file was changed after the program was compiled (level check). Compile the program again.',
  CPF5027: 'Another job holds the record the program needs.',
  MCH0802: 'The program expects another number of parameters. The PCML may be older than the program.',
  MCH1202: 'A number field contains something that is not a number. Check the input values and the data the program reads.',
  MCH1210: 'A number is too large for the field it was assigned to.',
  MCH1211: 'The program divided by zero.',
  MCH3601: 'The program used a parameter or pointer that was not passed. The PCML may be older than the program.',
  MCH4431: 'A program and a service program it uses do not fit together. Compile or bind the program again.',
  RNX0100: 'A position or length in a text operation is out of range.',
  RNX0121: 'The program used an array entry that does not exist.',
  RNX0907: 'A number field contains something that is not a number. Check the input values and the data the program reads.',
  RNX1218: 'Another job holds the record the program needs.',
  SQL0204: 'A table or other object was not found. Check the library list.',
  SQL0551: 'The user has no authority to a table or other object.',
  SQL0805: 'The SQL package of the program is missing.',
  SQL0913: 'Another job holds a row or table the program needs.',
};

export const meaningOf = (id: string | null) => (id ? (MEANINGS[id.replace(/^RNQ/, 'RNX')] ?? null) : null);

/** These only say that another message was not handled. */
const FOLLOW_UPS = new Set(['CPF9999', 'CEE9901', 'CPF9898', 'RNX9001', 'CPA0701', 'CPA0702']);

/**
 * The message that most likely is the cause: the first error in the job log
 * that is not merely the result of another one.
 */
export function causeOf(result: Pick<ProgramCallResponse, 'stage' | 'messages' | 'jobLog'>): ProgramMessage | null {
  if (result.stage === 'done') return null;
  const all = [...result.jobLog, ...result.messages];
  const errors = all.filter((message) => ['escape', 'inquiry', 'notify'].includes(message.type));
  return (
    errors.find((message) => message.id && !FOLLOW_UPS.has(message.id)) ??
    errors[0] ??
    all.find((message) => message.type === 'diagnostic' || message.severity >= 30) ??
    result.messages[0] ??
    null
  );
}

/** What a job that did not finish is doing. */
export function jobStatusText(status: string | null): string | null {
  if (!status) return null;
  const known: Record<string, string> = {
    LCKW: 'The job waits for a lock: another job holds a record or object it needs.',
    MSGW: 'The job waits for an answer to a message. Look at the last entry of its job log.',
    DLYW: 'The job is paused by a delay (DLYJOB).',
    DEQW: 'The job waits for an entry in a data queue.',
    RUN: 'The job is still working.',
    END: 'The job has ended.',
  };
  return known[status] ?? `The status of the job is ${status}.`;
}

/** Messages as text, for a ticket or mail. */
export const messagesText = (messages: ProgramMessage[]) =>
  messages
    .map((message) =>
      [`${message.id ?? '-'} (${message.type}, severity ${message.severity}) ${message.text ?? ''}`.trimEnd(), message.from && `  From: ${message.from}`, message.to && `  To: ${message.to}`, message.help && message.help.replace(/^/gm, '  ')]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
