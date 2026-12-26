import type { HttpEnvironmentVariable, HttpSendResponse } from '@tiger-developer-platform/contracts';

/**
 * Response checks and variable extraction. They are declarative (no scripts):
 * a check reads one value of the response and compares it, an extraction
 * saves one value into a variable for the next requests.
 */

/** Where a check or extraction reads its value. */
export type ValueSource = 'status' | 'time' | 'header' | 'json' | 'body';

export type TestOperator =
  | 'equals'
  | 'notEquals'
  | 'contains'
  | 'notContains'
  | 'exists'
  | 'notExists'
  | 'lessThan'
  | 'greaterThan'
  | 'matches';

export interface TestRow {
  id: string;
  enabled: boolean;
  source: ValueSource;
  /** Header name or JSON path ("data.items[0].id"); unused for status, time and body. */
  path: string;
  operator: TestOperator;
  /** Compared value; may hold {{variables}}. */
  expected: string;
}

export type VariableScope = 'environment' | 'collection';

export interface ExtractRow {
  id: string;
  enabled: boolean;
  /** Name of the variable to set. */
  variable: string;
  source: Exclude<ValueSource, 'time'>;
  path: string;
  /** Regular expression that picks a part of the value: its first group, or the whole match ('' for the whole value). */
  pattern: string;
  scope: VariableScope;
}

export interface TestResult {
  id: string;
  /** "status equals 200". */
  label: string;
  passed: boolean;
  /** The value read from the response, as text (null when not found). */
  actual: string | null;
  /** Why it failed, when that is not just a different value. */
  message: string | null;
}

export interface ExtractResult {
  id: string;
  variable: string;
  scope: VariableScope;
  /** The value read, or null when it was not found. */
  value: string | null;
  /** Why nothing was saved. */
  message: string | null;
}

export const SOURCE_LABELS: Record<ValueSource, string> = {
  status: 'Status',
  time: 'Time (ms)',
  header: 'Header',
  json: 'JSON path',
  body: 'Body text',
};

/** Labels when the checks read a database query's result (see scenario-query.ts). */
export const QUERY_SOURCE_LABELS: Record<ValueSource, string> = {
  status: 'Row count',
  time: 'Time (ms)',
  header: 'Header',
  json: 'Rows (path)',
  body: 'Result text',
};

export const OPERATOR_LABELS: Record<TestOperator, string> = {
  equals: 'equals',
  notEquals: 'does not equal',
  contains: 'contains',
  notContains: 'does not contain',
  exists: 'exists',
  notExists: 'does not exist',
  lessThan: 'is less than',
  greaterThan: 'is greater than',
  matches: 'matches regex',
};

/** Operators that take no expected value. */
export const UNARY_OPERATORS: TestOperator[] = ['exists', 'notExists'];

/** Sources that read a named or nested value. */
export const usesPath = (source: ValueSource) => source === 'header' || source === 'json';

const SOURCES: ValueSource[] = ['status', 'time', 'header', 'json', 'body'];
const OPERATORS = Object.keys(OPERATOR_LABELS) as TestOperator[];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const newId = () => crypto.randomUUID();

export const testRow = (partial: Partial<TestRow> = {}): TestRow => ({
  id: newId(),
  enabled: true,
  source: 'status',
  path: '',
  operator: 'equals',
  expected: '200',
  ...partial,
});

export const extractRow = (partial: Partial<ExtractRow> = {}): ExtractRow => ({
  id: newId(),
  enabled: true,
  variable: '',
  source: 'json',
  path: '',
  pattern: '',
  scope: 'environment',
  ...partial,
});

/** Checks from stored JSON (unknown fields dropped, missing ones filled). */
export function createTests(value: unknown): TestRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((row) => ({
    id: text(row.id) || newId(),
    enabled: row.enabled !== false,
    source: SOURCES.find((source) => source === row.source) ?? 'status',
    path: text(row.path),
    operator: OPERATORS.find((operator) => operator === row.operator) ?? 'equals',
    expected: text(row.expected),
  }));
}

export function createExtracts(value: unknown): ExtractRow[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isObject).map((row) => ({
    id: text(row.id) || newId(),
    enabled: row.enabled !== false,
    variable: text(row.variable),
    source: (['status', 'header', 'json', 'body'] as const).find((source) => source === row.source) ?? 'json',
    path: text(row.path),
    pattern: text(row.pattern),
    scope: row.scope === 'collection' ? 'collection' : 'environment',
  }));
}

// ---------------------------------------------------------------------------
// Reading values
// ---------------------------------------------------------------------------

/**
 * Parts of a JSON path: "data.items[0].id", "$.data['a b']", "items.length",
 * "[-1]" (the last item).
 */
export function parseJsonPath(path: string): Array<string | number> {
  const source = path.trim().replace(/^\$\.?/, '');
  const parts: Array<string | number> = [];
  const pattern = /\[\s*(-?\d+)\s*\]|\[\s*(['"])(.*?)\2\s*\]|\.?([^.[\]]+)/g;
  let match: RegExpExecArray | null;
  let consumed = 0;
  while ((match = pattern.exec(source)) !== null) {
    if (match.index !== consumed) throw new Error(`"${path}" is not a JSON path.`);
    consumed = pattern.lastIndex;
    if (match[1] !== undefined) parts.push(Number(match[1]));
    else if (match[3] !== undefined) parts.push(match[3]);
    else parts.push(match[4].trim());
  }
  if (consumed !== source.length) throw new Error(`"${path}" is not a JSON path.`);
  return parts;
}

/** The value at a JSON path; found is false when a part is missing. */
export function readJsonPath(data: unknown, path: string): { found: boolean; value: unknown } {
  let current: unknown = data;
  for (const part of parseJsonPath(path)) {
    if (Array.isArray(current)) {
      if (part === 'length') {
        current = current.length;
        continue;
      }
      const index = typeof part === 'number' ? part : /^-?\d+$/.test(part) ? Number(part) : NaN;
      const at = index < 0 ? current.length + index : index;
      if (!Number.isInteger(at) || at < 0 || at >= current.length) return { found: false, value: undefined };
      current = current[at];
    } else if (isObject(current) && Object.prototype.hasOwnProperty.call(current, String(part))) {
      current = current[String(part)];
    } else if (typeof current === 'string' && part === 'length') {
      current = current.length;
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: current };
}

/** Reads values of one response (the body is parsed once). */
export class ResponseReader {
  private json: { parsed: boolean; value: unknown; error: string | null } = { parsed: false, value: undefined, error: null };
  private readonly response: HttpSendResponse;

  constructor(response: HttpSendResponse) {
    this.response = response;
  }

  private parsedBody(): unknown {
    if (!this.json.parsed) {
      this.json.parsed = true;
      if (this.response.bodyEncoding !== 'text') this.json.error = 'The body is not text.';
      else {
        try {
          this.json.value = JSON.parse(this.response.body);
        } catch {
          this.json.error = 'The body is not JSON.';
        }
      }
    }
    if (this.json.error) throw new Error(this.json.error);
    return this.json.value;
  }

  read(source: ValueSource, path: string): { found: boolean; value: unknown } {
    switch (source) {
      case 'status':
        return { found: true, value: this.response.status };
      case 'time':
        return { found: true, value: this.response.totalMs };
      case 'body':
        return { found: true, value: this.response.bodyEncoding === 'text' ? this.response.body : '' };
      case 'header': {
        const name = path.trim().toLowerCase();
        if (!name) throw new Error('Enter the header name.');
        const values = this.response.headers.filter((header) => header.name.toLowerCase() === name).map((header) => header.value);
        return values.length ? { found: true, value: values.join(', ') } : { found: false, value: undefined };
      }
      case 'json':
        return path.trim() ? readJsonPath(this.parsedBody(), path) : { found: true, value: this.parsedBody() };
    }
  }
}

/** A read value as text: strings as they are, everything else as JSON. */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  return JSON.stringify(value);
}

/** The expected text as a JSON value when it is one (200, true, null, {"a":1}), else as text. */
function expectedValue(expected: string): unknown {
  const trimmed = expected.trim();
  if (trimmed === '') return '';
  try {
    return JSON.parse(trimmed);
  } catch {
    return expected;
  }
}

function sameValue(actual: unknown, expected: string): boolean {
  if (typeof actual === 'string') return actual === expected;
  return JSON.stringify(actual) === JSON.stringify(expectedValue(expected));
}

function contains(actual: unknown, expected: string): boolean {
  if (Array.isArray(actual)) return actual.some((item) => sameValue(item, expected));
  return asText(actual).includes(expected);
}

const number = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN);

/** "status equals 200", "header Content-Type contains json". */
export function describeTest(row: TestRow, labels: Record<ValueSource, string> = SOURCE_LABELS): string {
  const subject =
    row.source === 'header'
      ? `header ${row.path.trim() || '?'}`
      : row.source === 'json'
        ? row.path.trim() || (labels === SOURCE_LABELS ? 'JSON body' : 'rows')
        : labels[row.source].toLowerCase();
  return UNARY_OPERATORS.includes(row.operator)
    ? `${subject} ${OPERATOR_LABELS[row.operator]}`
    : `${subject} ${OPERATOR_LABELS[row.operator]} ${row.expected}`;
}

/** A regular expression; flags may be written at its start, as in Java: "(?i)token" (i, m and s). */
export function regexOf(source: string): RegExp {
  const flags = /^\(\?([ims]+)\)/.exec(source);
  try {
    return flags ? new RegExp(source.slice(flags[0].length), [...new Set(flags[1])].join('')) : new RegExp(source);
  } catch {
    throw new Error(`"${source}" is not a valid regular expression.`);
  }
}

/** Runs the enabled checks; `resolve` fills {{variables}} in the expected values. */
export function runTests(
  rows: TestRow[],
  response: HttpSendResponse,
  resolve: (text: string) => string = (value) => value,
  labels: Record<ValueSource, string> = SOURCE_LABELS,
): TestResult[] {
  const reader = new ResponseReader(response);
  return rows
    .filter((row) => row.enabled)
    .map((source) => {
      const row = { ...source, expected: resolve(source.expected), path: resolve(source.path) };
      const label = describeTest(row, labels);
      let read: { found: boolean; value: unknown };
      try {
        read = reader.read(row.source, row.path);
      } catch (error) {
        return { id: row.id, label, passed: row.operator === 'notExists', actual: null, message: (error as Error).message };
      }
      const actual = read.found ? asText(read.value) : null;
      const result = (passed: boolean, message: string | null = null): TestResult => ({ id: row.id, label, passed, actual, message });
      switch (row.operator) {
        case 'exists':
          return result(read.found && read.value !== null);
        case 'notExists':
          return result(!read.found || read.value === null);
        default:
          if (!read.found) return result(false, 'Not found in the response.');
      }
      switch (row.operator) {
        case 'equals':
          return result(sameValue(read.value, row.expected));
        case 'notEquals':
          return result(!sameValue(read.value, row.expected));
        case 'contains':
          return result(contains(read.value, row.expected));
        case 'notContains':
          return result(!contains(read.value, row.expected));
        case 'lessThan':
        case 'greaterThan': {
          const [left, right] = [number(read.value), number(row.expected)];
          if (Number.isNaN(left) || Number.isNaN(right)) return result(false, 'Both values must be numbers.');
          return result(row.operator === 'lessThan' ? left < right : left > right);
        }
        case 'matches':
          try {
            return result(regexOf(row.expected).test(asText(read.value)));
          } catch (error) {
            return result(false, (error as Error).message);
          }
      }
    });
}

/** Reads the values the enabled extractions save; `resolve` fills {{variables}} in their patterns. */
export function extractValues(rows: ExtractRow[], response: HttpSendResponse, resolve: (text: string) => string = (value) => value): ExtractResult[] {
  const reader = new ResponseReader(response);
  return rows
    .filter((row) => row.enabled && row.variable.trim())
    .map((row) => {
      const base = { id: row.id, variable: row.variable.trim(), scope: row.scope };
      try {
        // Without a name, a pattern searches all headers ("Name: value" lines).
        const allHeaders = row.source === 'header' && row.pattern && !row.path.trim();
        const read = allHeaders ? { found: true, value: response.headers.map((header) => `${header.name}: ${header.value}`).join('\n') } : reader.read(row.source, row.path);
        if (row.pattern && read.found && read.value !== undefined) {
          const match = regexOf(resolve(row.pattern)).exec(asText(read.value));
          // A group that took no part in the match is empty.
          return match ? { ...base, value: (match.length > 1 ? match[1] : match[0]) ?? '', message: null } : { ...base, value: null, message: 'The pattern does not match.' };
        }
        return read.found && read.value !== undefined
          ? { ...base, value: asText(read.value), message: null }
          : { ...base, value: null, message: 'Not found in the response.' };
      } catch (error) {
        return { ...base, value: null, message: (error as Error).message };
      }
    });
}

/**
 * The variables with `values` set: existing rows keep their place and secret
 * flag (and are enabled), new ones are added; a null value removes the
 * variable (every row of that name).
 */
export function setVariables(variables: HttpEnvironmentVariable[], values: Record<string, string | null>): HttpEnvironmentVariable[] {
  const pending = new Map(Object.entries(values));
  const next: HttpEnvironmentVariable[] = [];
  for (const variable of variables) {
    const name = variable.name.trim();
    if (!pending.has(name)) {
      next.push(variable);
      continue;
    }
    const value = pending.get(name);
    if (value === null) continue;
    pending.delete(name);
    next.push({ ...variable, value: value!, enabled: true });
  }
  for (const [name, value] of pending) if (value !== null) next.push({ id: newId(), name, value, enabled: true, secret: false });
  return next;
}
