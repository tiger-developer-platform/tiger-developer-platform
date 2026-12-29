import type { DatabaseType } from '@tiger-developer-platform/contracts';

import type { ColumnType } from './column-types';

/**
 * A value on its way between two databases: numbers with many digits and all
 * dates are text ("12.30", "2024-05-01 10:00:00.123", "…+03:00"), so neither
 * the precision of JavaScript numbers nor this computer's time zone changes them.
 */
export type CellValue = null | string | number | bigint | boolean | Buffer;

export interface ConvertOptions {
  trimChar: boolean;
  target: DatabaseType;
  /** The target column accepts NULL. */
  nullable: boolean;
}

const TRUE = /^(1|t|true|y|yes|e|evet|on)$/i;
const FALSE = /^(0|f|false|n|no|h|hayır|hayir|off|)$/i;
const DATE_TIME = /^(\d{4,}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.(\d+))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?(?::?\d{2})?)?$/i;
const TIME = /^(?:\d{4}-\d{2}-\d{2}[T ])?(-?\d{1,3}:\d{2}(?::\d{2})?)(?:\.(\d+))?/;

const pad = (value: number) => String(value).padStart(2, '0');

const textOf = (value: Exclude<CellValue, null>) => {
  // Some client libraries return dates of expressions as Date.
  if ((value as unknown) instanceof Date) return (value as unknown as Date).toISOString().replace('T', ' ').replace('Z', '');
  return Buffer.isBuffer(value) ? value.toString('hex').toUpperCase() : String(value);
};

const fraction = (digits: string | undefined, scale: number | undefined) => {
  const kept = (digits ?? '').slice(0, scale ?? 9).replace(/0+$/, '');
  return kept ? `.${kept}` : '';
};

const offsetText = (offset: string) => {
  if (/^z$/i.test(offset)) return '+00:00';
  const digits = offset.slice(1).replace(/:/g, '').padEnd(4, '0');
  return `${offset[0]}${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
};

/** Date and time for a column with or without a time zone. */
function timestampText(text: string, type: ColumnType): string {
  const parts = DATE_TIME.exec(text.trim());
  // Something the database may still understand, such as "infinity".
  if (!parts) return text;
  const [, date, time = '00:00:00', digits, zone] = parts;
  const seconds = time.length === 5 ? `${time}:00` : time;
  if (type.kind === 'timestamptz') return `${date} ${seconds}${fraction(digits, type.scale)}${zone ? offsetText(zone) : '+00:00'}`;
  if (!zone || /^(z|[+-]00(:?00)?)$/i.test(zone)) return `${date} ${seconds}${fraction(digits, type.scale)}`;
  const utc = new Date(`${date}T${seconds}${offsetText(zone)}`);
  if (Number.isNaN(utc.getTime())) return text;
  const day = `${String(utc.getUTCFullYear()).padStart(4, '0')}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}`;
  return `${day} ${pad(utc.getUTCHours())}:${pad(utc.getUTCMinutes())}:${pad(utc.getUTCSeconds())}${fraction(digits, type.scale)}`;
}

/** A value the user typed, as the target column takes it; an error when it does not fit. */
export function fixedValue(text: string | null, to: ColumnType, options: ConvertOptions): CellValue {
  if (text === null) return null;
  const refuse = (what: string) => new Error(`"${text.slice(0, 50)}" is not ${what}`);
  const typed = text.trim();
  const flag = /^(true|false)$/i.test(typed) ? /^true$/i.test(typed) : null;
  let value = text;
  switch (to.kind) {
    case 'integer':
    case 'decimal':
    case 'float':
      // Databases without a type for true and false keep them as 1 and 0.
      value = flag === null ? typed : String(Number(flag));
      if (!(to.kind === 'integer' ? /^[+-]?\d+$/ : /^[+-]?\d+(\.\d+)?(e[+-]?\d+)?$/i).test(value)) throw refuse(to.kind === 'integer' ? 'a whole number' : 'a number');
      break;
    case 'boolean':
      if (!typed) throw refuse('true or false');
      break;
    case 'date':
    case 'timestamp':
    case 'timestamptz':
      if (!DATE_TIME.test(typed)) throw refuse('a date like 2024-12-31 or 2024-12-31 23:59:59');
      break;
    case 'time':
      if (!TIME.test(typed)) throw refuse('a time like 23:59:59');
      break;
    case 'char':
    case 'varchar':
      if (to.size === 1 && flag !== null) value = flag ? 'Y' : 'N';
      if (to.size !== undefined && value.length > to.size) throw new Error(`"${text.slice(0, 50)}" is longer than ${to.size} characters`);
  }
  return converter({ kind: 'text' }, to, options)(value);
}

/** Function that turns the values of a source column into what the target column takes. */
export function converter(from: ColumnType, to: ColumnType, options: ConvertOptions): (value: CellValue) => CellValue {
  const { target } = options;
  // MySQL's zero date is no date.
  const noDate = (value: CellValue) => options.nullable && typeof value === 'string' && value.startsWith('0000-00-00');
  switch (to.kind) {
    case 'integer':
    case 'decimal':
    case 'float':
      return (value) => (value === null ? null : typeof value === 'boolean' ? Number(value) : typeof value === 'string' ? value.trim() : Buffer.isBuffer(value) ? textOf(value) : value);
    case 'boolean':
      return (value) => {
        if (value === null || typeof value === 'boolean') return value;
        const text = textOf(value).trim();
        if (TRUE.test(text)) return true;
        if (FALSE.test(text)) return text === '' && options.nullable ? null : false;
        throw new Error(`"${text.slice(0, 50)}" is not true or false`);
      };
    case 'date':
      return (value) => (value === null || noDate(value) ? null : textOf(value).trim().replace(/^(\d{4,}-\d{2}-\d{2})[T ].*$/s, '$1'));
    case 'time':
      return (value) => {
        if (value === null) return null;
        const parts = TIME.exec(textOf(value).trim());
        return parts ? `${parts[1].length === 5 ? `${parts[1]}:00` : parts[1]}${fraction(parts[2], to.scale)}` : textOf(value);
      };
    case 'timestamp':
    case 'timestamptz':
      return (value) => (value === null || noDate(value) ? null : timestampText(textOf(value), to));
    case 'binary':
      return (value) => (value === null || Buffer.isBuffer(value) ? value : Buffer.from(String(value), 'utf8'));
    default: {
      const trim = options.trimChar && from.kind === 'char';
      // PostgreSQL text cannot hold the character 0, which old files have.
      const dropZero = target === 'postgresql';
      // For Oracle an empty text is NULL, which a NOT NULL column refuses.
      const blank = target === 'oracle' && !options.nullable ? ' ' : '';
      return (value) => {
        if (value === null) return null;
        let text = textOf(value);
        if (trim) text = text.replace(/ +$/, '');
        if (dropZero && text.includes('\0')) text = text.replaceAll('\0', '');
        return text === '' ? blank : text;
      };
    }
  }
}
