/*
 * JMeter scripts (JSR223 and BeanShell pre-processors) converted to
 * pre-request scripts. JMeter scripts are mostly Groovy with Java classes;
 * the app runs JavaScript. The part of the language and of the Java classes
 * that such scripts use most is parsed and written as JavaScript. Anything
 * else stops the conversion with a reason: a script is converted as a whole or
 * not at all, never into something that quietly does less.
 */

export interface JMeterScriptSource {
  name: string;
  /** "groovy", "beanshell", "java", "javascript"… */
  language: string;
  script: string;
  /** The script file it runs instead, if any. */
  file: string;
}

export interface ConvertedScript {
  /** JavaScript; the original as comments when it could not be converted. */
  code: string;
  /** Helper functions the code uses. */
  helpers: Set<string>;
  /** Why it was not converted (null: it was). */
  problem: string | null;
}

// ---------------------------------------------------------------------------
// Helper functions written above a converted script, when it uses them
// ---------------------------------------------------------------------------

const HELPERS: Record<string, string> = {
  getVar: `// A JMeter variable (vars.get).
const getVar = (name) => (tdp.variables.has(name) ? tdp.variables.replaceIn(tdp.variables.get(name)) : null);`,
  setVar: `// Sets a JMeter variable (vars.put): for this request and the ones after it.
const setVar = (name, value) => {
  tdp.variables.set(name, value);
  try {
    tdp.environment.set(name, value);
  } catch {
    tdp.collectionVariables.set(name, value);
  }
};`,
  getBody: `// The request body with its variables filled in.
const getBody = () => tdp.variables.replaceIn(tdp.request.body.raw);`,
  randomInt: `// A random whole number from min up to, but not including, max.
const randomInt = (min, max) => min + Math.floor(Math.random() * (max - min));`,
  randomText: `const randomText = (length, characters) => Array.from({ length }, () => characters[Math.floor(Math.random() * characters.length)]).join('');`,
  range: `const range = (from, to) => Array.from({ length: Math.abs(to - from) + 1 }, (_, index) => (from <= to ? from + index : from - index));`,
  toNumber: `const toNumber = (value) => {
  const number = Number(value);
  if (value === null || String(value).trim() === '' || Number.isNaN(number)) throw new Error('Not a number: ' + value);
  return number;
};`,
  toText: `const toText = (value) => {
  if (typeof value === 'object' && value !== null) throw new Error('Expected text, got ' + JSON.stringify(value));
  return String(value ?? null);
};`,
  truthy: `const truthy = (value) => (Array.isArray(value) ? value.length > 0 : value && typeof value === 'object' && !(value instanceof Date) ? Object.keys(value).length > 0 : Boolean(value));`,
  sizeOf: `const sizeOf = (value) => (typeof value === 'string' || Array.isArray(value) ? value.length : Object.keys(value).length);`,
  base64: `const base64 = (text) => btoa(encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));`,
  addTime: `const addTime = (date, amount, unit) => {
  const next = new Date(date);
  if (unit === 'months') {
    const day = next.getDate();
    next.setDate(1);
    next.setMonth(next.getMonth() + amount);
    next.setDate(Math.min(day, new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate()));
  } else if (unit === 'days') next.setDate(next.getDate() + amount);
  else next.setTime(next.getTime() + amount);
  return next;
};`,
  formatDate: `const formatDate = (date, pattern) => {
  const pad = (value, length = 2) => String(value).padStart(length, '0');
  const offset = -date.getTimezoneOffset();
  const zone = (separator) => (offset < 0 ? '-' : '+') + pad(Math.floor(Math.abs(offset) / 60)) + separator + pad(Math.abs(offset) % 60);
  const hour12 = date.getHours() % 12 || 12;
  const parts = {
    yyyy: () => pad(date.getFullYear(), 4), uuuu: () => pad(date.getFullYear(), 4), yy: () => pad(date.getFullYear() % 100),
    MM: () => pad(date.getMonth() + 1), M: () => date.getMonth() + 1, dd: () => pad(date.getDate()), d: () => date.getDate(),
    HH: () => pad(date.getHours()), H: () => date.getHours(), hh: () => pad(hour12), h: () => hour12,
    mm: () => pad(date.getMinutes()), m: () => date.getMinutes(), ss: () => pad(date.getSeconds()), s: () => date.getSeconds(),
    SSS: () => pad(date.getMilliseconds(), 3), XXX: () => (offset ? zone(':') : 'Z'), Z: () => zone(''),
  };
  return pattern.replace(/'([^']*)'|([A-Za-z])\\2*/g, (match, quoted) => (quoted === undefined ? String(parts[match]()) : quoted || "'"));
};`,
};

const DATE_PARTS = new Set(['yyyy', 'uuuu', 'yy', 'MM', 'M', 'dd', 'd', 'HH', 'H', 'hh', 'h', 'mm', 'm', 'ss', 's', 'SSS', 'XXX', 'Z']);

/** The helpers' code, in a fixed order. */
export const helperCode = (names: ReadonlySet<string>): string =>
  Object.entries(HELPERS)
    .flatMap(([name, code]) => (names.has(name) ? [code] : []))
    .join('\n');

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

class Unsupported extends Error {
  line: number;
  constructor(message: string, line: number) {
    super(message);
    this.line = line;
  }
}

type TextPart = { text: string } | { variable: string } | { code: string };

interface Token {
  kind: 'id' | 'number' | 'string' | 'op' | 'end';
  value: string;
  parts: TextPart[];
  /** First token of its line. */
  newLine: boolean;
  line: number;
  comments: string[];
}

const OPERATORS = ['<=>', '**=', '>>>', '==~', '...', '===', '!==', '->', '==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '%=', '<<', '?:', '?.', '..', '=~', '::', '*.'];
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };

function tokenize(source: string, groovy: boolean, firstLine = 1): Token[] {
  const tokens: Token[] = [];
  let at = 0;
  let line = firstLine;
  let newLine = true;
  let comments: string[] = [];
  const push = (kind: Token['kind'], value: string, parts: TextPart[] = [], startLine = line) => {
    tokens.push({ kind, value, parts, newLine, line: startLine, comments });
    newLine = false;
    comments = [];
  };

  /** A quoted text from `at`; ${…} are JMeter variables or, in double quotes, Groovy expressions. */
  const quoted = () => {
    const quote = source[at];
    const mark = groovy && source.startsWith(quote.repeat(3), at) ? quote.repeat(3) : quote;
    const startLine = line;
    const parts: TextPart[] = [];
    let text = '';
    const flush = () => {
      if (text) parts.push({ text });
      text = '';
    };
    at += mark.length;
    for (;;) {
      if (at >= source.length || (mark.length === 1 && source[at] === '\n')) throw new Unsupported('a text is not closed', startLine);
      if (source.startsWith(mark, at)) break;
      const char = source[at];
      if (char === '\\') {
        const next = source[at + 1] ?? '';
        if (next === 'u') {
          const hex = /^[0-9a-fA-F]{4}/.exec(source.slice(at + 2));
          if (!hex) throw new Unsupported('a \\u escape is not valid', line);
          text += String.fromCharCode(parseInt(hex[0], 16));
          at += 6;
          continue;
        }
        if (next === '\n') line += 1;
        else text += ESCAPES[next] ?? next;
        at += 2;
      } else if (char === '$' && source[at + 1] === '{') {
        let depth = 0;
        let end = at + 1;
        for (; end < source.length; end += 1) {
          if (source[end] === '{') depth += 1;
          else if (source[end] === '}' && (depth -= 1) === 0) break;
        }
        if (end >= source.length) throw new Unsupported('"${" is not closed', line);
        const inner = source.slice(at + 2, end).trim();
        flush();
        if (/^[\w.-]+$/.test(inner) && !/^[A-Za-z_]\w*\.\w/.test(inner)) parts.push({ variable: inner });
        else if (inner.startsWith('__') || (groovy && quote === '"')) parts.push({ code: inner });
        else parts.push({ variable: inner });
        line += inner.split('\n').length - 1;
        at = end + 1;
      } else if (groovy && quote === '"' && char === '$' && /[A-Za-z_]/.test(source[at + 1] ?? '')) {
        const name = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*/.exec(source.slice(at + 1))![0];
        flush();
        parts.push({ code: name });
        at += name.length + 1;
      } else {
        if (char === '\n') line += 1;
        text += char;
        at += 1;
      }
    }
    at += mark.length;
    flush();
    push('string', '', parts, startLine);
  };

  while (at < source.length) {
    const char = source[at];
    const rest = source.slice(at, at + 400);
    if (char === '\n') {
      line += 1;
      newLine = true;
      at += 1;
    } else if (/\s/.test(char)) {
      at += 1;
    } else if (rest.startsWith('//')) {
      const end = source.indexOf('\n', at);
      const stop = end === -1 ? source.length : end;
      comments.push(source.slice(at, stop).trimEnd());
      at = stop;
    } else if (rest.startsWith('/*')) {
      const end = source.indexOf('*/', at);
      if (end === -1) throw new Unsupported('a comment is not closed', line);
      const comment = source.slice(at, end + 2);
      comments.push(comment);
      if (comment.includes('\n')) newLine = true;
      line += comment.split('\n').length - 1;
      at = end + 2;
    } else if (char === '"' || char === "'") {
      quoted();
    } else if (/\d/.test(char)) {
      const text = /^(?:0[xX][0-9a-fA-F]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest)![0];
      at += text.length;
      if (/[lLgGdDfFiI]/.test(source[at] ?? '') && !/\w/.test(source[at + 1] ?? '')) at += 1;
      else if (/[A-Za-z_]/.test(source[at] ?? '')) throw new Unsupported(`the number "${text}${source[at]}" is not supported`, line);
      const plain = text.replace(/_/g, '');
      if (/^0\d/.test(plain)) throw new Unsupported('octal numbers are not supported', line);
      if (Number.isInteger(Number(plain)) && !Number.isSafeInteger(Number(plain))) throw new Unsupported(`the number ${plain} is too large`, line);
      push('number', plain);
    } else if (/[A-Za-z_\u00c0-\uffff]/.test(char)) {
      const name = /^[\w\u00c0-\uffff]+/.exec(source.slice(at))![0];
      push('id', name);
      at += name.length;
    } else {
      if (rest.startsWith('${')) throw new Unsupported('a JMeter ${variable} outside quotes is not supported: use vars.get("name")', line);
      const operator = OPERATORS.find((item) => rest.startsWith(item)) ?? char;
      push('op', operator);
      at += operator.length;
    }
  }
  newLine = true;
  push('end', '');
  return tokens;
}

// ---------------------------------------------------------------------------
// Values and types
// ---------------------------------------------------------------------------

type Type =
  | 'string' | 'char' | 'int' | 'number' | 'boolean' | 'null' | 'list' | 'map' | 'date' | 'localDate' | 'localDateTime' | 'instant' | 'uuid' | 'error' | 'void'
  // Not known when converting: a function's parameter, a value read from JSON.
  | 'unknown'
  // Only used while converting; they have no JavaScript value.
  | 'class' | 'random' | 'slurper' | 'formatter' | 'jsonText' | 'bytes' | 'encoder' | 'sampler' | 'arguments' | 'argument' | 'headers' | 'header' | 'vars' | 'log' | 'builder' | 'closure';

const PHANTOMS = new Set<Type>(['class', 'random', 'slurper', 'formatter', 'jsonText', 'bytes', 'encoder', 'sampler', 'arguments', 'argument', 'headers', 'header', 'vars', 'log', 'closure']);

interface Value {
  code: string;
  type: Type;
  /** Precedence of `code`: 1 conditional, 2 ||, 3 &&, 4 equality, 5 comparison, 6 +, 7 *, 8 unary, 9 anything tighter. */
  level: number;
  /** Type of a list's items. */
  item?: Type;
  /** The text itself, when it is a constant. */
  constant?: string;
  /** A class name, date pattern, etc. of a value that exists only while converting. */
  detail?: string;
  values?: Value[];
  closure?: Closure;
}

interface Closure {
  parameters: string[];
  start: number;
}

interface Local {
  name: string;
  value: Value;
  declared: Type | null;
}

const value = (code: string, type: Type, extra: Partial<Value> = {}): Value => ({ code, type, level: 9, ...extra });
const phantom = (type: Type, extra: Partial<Value> = {}): Value => value('', type, extra);

/** A text as a JavaScript literal. */
const quote = (text: string) => (/^[^'\\\n\r\u2028\u2029]*$/.test(text) ? `'${text}'` : JSON.stringify(text));

const numeric = (type: Type) => type === 'int' || type === 'number';

const TYPE_NAMES: Record<string, Type> = {
  String: 'string', GString: 'string', CharSequence: 'string', int: 'int', Integer: 'int', long: 'int', Long: 'int', short: 'int', Short: 'int', BigInteger: 'int',
  double: 'number', Double: 'number', float: 'number', Float: 'number', BigDecimal: 'number', Number: 'number', boolean: 'boolean', Boolean: 'boolean', char: 'char', Character: 'char',
  List: 'list', ArrayList: 'list', Collection: 'list', Map: 'map', HashMap: 'map', LinkedHashMap: 'map', Date: 'date', LocalDate: 'localDate', LocalDateTime: 'localDateTime', Instant: 'instant',
};

const KEYWORDS = new Set(['if', 'else', 'for', 'while', 'do', 'return', 'throw', 'try', 'catch', 'finally', 'new', 'in', 'as', 'instanceof', 'switch', 'case', 'default', 'break', 'continue', 'import', 'package', 'class', 'interface', 'enum', 'assert', 'def', 'var', 'final', 'static', 'println', 'print', 'null', 'true', 'false', 'this', 'super', 'void']);

/** Names that mean something else in the converted script. */
const TAKEN = new Set([...Object.keys(HELPERS), 'tdp', 'pm', 'console', 'btoa', 'atob', 'crypto', 'await', 'async', 'let', 'const', 'function', 'delete', 'typeof', 'with', 'yield', 'export', 'arguments', 'eval', 'undefined', 'NaN', 'Infinity', 'debugger', 'Math', 'Number', 'String', 'Array', 'Object', 'JSON', 'Date', 'RegExp', 'Error', 'Boolean', 'encodeURIComponent', 'decodeURIComponent', 'parseInt', 'enum', 'extends', 'package', 'private', 'protected', 'public', 'implements', 'static', 'case', 'default', 'var', 'void']);

const TIME_UNITS: Record<string, [unit: string, factor: number]> = {
  Years: ['months', 12], Months: ['months', 1], Weeks: ['days', 7], Days: ['days', 1], Hours: ['ms', 3_600_000], Minutes: ['ms', 60_000], Seconds: ['ms', 1000],
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

// ---------------------------------------------------------------------------
// Groovy / Java → JavaScript
// ---------------------------------------------------------------------------

class ScriptConverter {
  tokens: Token[];
  at = 0;
  /** Depth of ( and [: line ends mean nothing inside them. */
  nesting = 0;
  readonly groovy: boolean;
  readonly helpers = new Set<string>();
  readonly scopes: Array<Map<string, Local>> = [new Map()];
  readonly functions = new Map<string, Type>();
  /** Variables assigned after their declaration. */
  readonly assigned = new Set<string>();
  /** Return type of the function being converted. */
  returns: Type | null = null;

  constructor(source: string, groovy: boolean) {
    this.groovy = groovy;
    this.tokens = tokenize(source, groovy);
    this.scan();
  }

  /** Finds functions (they may be called above their definition) and reassigned variables. */
  scan() {
    const { tokens } = this;
    tokens.forEach((token, index) => {
      if (token.kind !== 'id') return;
      const next = tokens[index + 1];
      const before = tokens[index - 1];
      if (next.kind === 'op' && (/^(?:[-+*/%]=|\+\+|--|<<)$/.test(next.value) || next.value === '=')) {
        const declaration = next.value === '=' && before && !token.newLine && ((before.kind === 'id' && !['else', 'return', 'do'].includes(before.value)) || before.value === '>' || before.value === ']');
        if (!declaration) this.assigned.add(token.value);
      }
      if (before?.value === '++' || before?.value === '--') this.assigned.add(token.value);
      if (next.value === '(' && before?.kind === 'id' && !token.newLine && (!KEYWORDS.has(before.value) || before.value === 'def' || before.value === 'void')) {
        let depth = 0;
        let end = index + 1;
        for (; end < tokens.length; end += 1) {
          if (tokens[end].value === '(' && tokens[end].kind === 'op') depth += 1;
          else if (tokens[end].value === ')' && tokens[end].kind === 'op' && (depth -= 1) === 0) break;
        }
        if (tokens[end + 1]?.value === '{') this.functions.set(token.value, before.value === 'void' ? 'void' : (TYPE_NAMES[before.value] ?? 'unknown'));
      }
    });
  }

  get token() {
    return this.tokens[this.at];
  }

  fail(message: string): never {
    throw new Unsupported(message, this.token.line);
  }

  /** The current token is this operator (on the same line, unless inside brackets). */
  is(operator: string, anyLine = false) {
    const token = this.token;
    return token.kind === 'op' && token.value === operator && (anyLine || this.nesting > 0 || !token.newLine);
  }

  isWord(word: string) {
    return this.token.kind === 'id' && this.token.value === word;
  }

  take(operator: string, anyLine = false) {
    if (!this.is(operator, anyLine)) return false;
    this.at += 1;
    return true;
  }

  expect(operator: string) {
    if (!this.take(operator, true)) this.fail(this.token.kind === 'end' ? `"${operator}" is missing at the end` : `"${this.token.value || 'text'}" is not supported here`);
  }

  word() {
    if (this.token.kind !== 'id') this.fail('a name is missing');
    this.at += 1;
    return this.tokens[this.at - 1].value;
  }

  nested<T>(run: () => T, depth = this.nesting + 1): T {
    const before = this.nesting;
    this.nesting = depth;
    try {
      return run();
    } finally {
      this.nesting = before;
    }
  }

  use(helper: string) {
    this.helpers.add(helper);
    return helper;
  }

  local(name: string) {
    for (let index = this.scopes.length - 1; index >= 0; index -= 1) {
      const found = this.scopes[index].get(name);
      if (found) return found;
    }
    return null;
  }

  declare(name: string, initial: Value, declared: Type | null = null): Local {
    if (this.local(name)) this.fail(`"${name}" is declared twice`);
    const local: Local = { name: TAKEN.has(name) ? `${name}_` : name, value: initial, declared };
    this.scopes[this.scopes.length - 1].set(name, local);
    return local;
  }

  inScope<T>(run: () => T): T {
    this.scopes.push(new Map());
    try {
      return run();
    } finally {
      this.scopes.pop();
    }
  }

  // --- Values ---------------------------------------------------------------

  /** `code` in brackets when it binds less tightly than needed. */
  tight(item: Value, level: number) {
    this.real(item);
    return item.level < level || (level === 9 && /^\d/.test(item.code)) ? `(${item.code})` : item.code;
  }

  /** Refuses values that have no JavaScript form of their own. */
  real(item: Value) {
    if (item.type === 'void') this.fail('a call without a result is used as a value');
    if (PHANTOMS.has(item.type)) this.fail(`${item.detail ? `"${item.detail}"` : `this use of a ${item.type}`} is not supported here`);
    return item;
  }

  /** The value as text, as Java writes it. */
  text(item: Value): Value {
    switch (item.type) {
      case 'string':
      case 'char':
      case 'builder':
      case 'uuid':
        return { ...item, type: 'string' };
      case 'int':
      case 'number':
      case 'boolean':
      case 'null':
        return value(`String(${item.code})`, 'string');
      case 'localDate':
        return value(`${this.use('formatDate')}(${item.code}, 'yyyy-MM-dd')`, 'string');
      case 'instant':
        return value(`${this.tight(item, 9)}.toISOString()`, 'string');
      case 'unknown':
        return value(`${this.use('toText')}(${item.code})`, 'string');
      default:
        this.real(item);
        return this.fail(`a ${item.type} written as text is not supported: Java formats it differently`);
    }
  }

  /** Part of a text built with + or ${}: numbers need no conversion. */
  textPart(item: Value): Value {
    return numeric(item.type) || item.type === 'boolean' || item.type === 'null' ? item : this.text(item);
  }

  condition(item: Value): Value {
    switch (item.type) {
      case 'boolean':
      case 'string':
      case 'char':
      case 'int':
      case 'number':
      case 'null':
        return item;
      case 'list':
        return value(`${this.tight(item, 9)}.length > 0`, 'boolean', { level: 5 });
      default:
        this.real(item);
        return value(`${this.use('truthy')}(${item.code})`, 'boolean');
    }
  }

  getVar(name: Value): Value {
    return value(`${this.use('getVar')}(${this.text(name).code})`, 'string');
  }

  pattern(item: Value | undefined): string {
    const text = item?.constant;
    if (text === undefined) return this.fail('a date format that is not a constant text is not supported');
    for (const match of text.matchAll(/'[^']*'|([A-Za-z])\1*/g)) {
      if (!match[0].startsWith("'") && !DATE_PARTS.has(match[0])) this.fail(`the date format letter "${match[0]}" is not supported`);
    }
    return text;
  }

  format(date: Value, pattern: string) {
    return value(`${this.use('formatDate')}(${date.code}, ${quote(pattern)})`, 'string');
  }

  shift(date: Value, amount: Value, unit: string, sign: number): Value {
    const [name, factor] = TIME_UNITS[unit] ?? this.fail(`"${unit}" is not supported`);
    const minus = sign < 0 ? '-' : '';
    const code = /^\d+$/.test(amount.code) ? String(sign * factor * Number(amount.code)) : `${minus}${this.tight(amount, 8)}${factor === 1 ? '' : ` * ${factor}`}`;
    return value(`${this.use('addTime')}(${date.code}, ${code}, '${name}')`, date.type);
  }

  number(item: Value): Value {
    if (numeric(item.type)) return item;
    if (item.type === 'string' || item.type === 'char' || item.type === 'unknown') return value(`${this.use('toNumber')}(${item.code})`, 'number');
    return this.fail(`a ${item.type} used as a number is not supported`);
  }

  int(item: Value): Value {
    const result = this.number(item);
    if (item.type === 'int') return item;
    if (item.type === 'string' || item.type === 'char') return { ...result, type: 'int' };
    return value(`Math.trunc(${result.code})`, 'int');
  }

  /** A value put in a variable (or parameter) of a declared type. */
  coerce(item: Value, declared: Type | null): Value {
    if (!declared || item.type === declared || item.type === 'null') return item;
    if (declared === 'string') return this.text(item);
    if (item.type === 'unknown') return { ...item, type: declared };
    if (declared === 'int' && item.type === 'number') return this.int(item);
    if (declared === 'number' && item.type === 'int') return { ...item, type: 'number' };
    if (declared === 'char' && item.type === 'string') return { ...item, type: 'char' };
    return this.fail(`a ${item.type} put in a variable of another type is not supported`);
  }

  // --- Expressions ----------------------------------------------------------

  expression(): Value {
    const condition = this.or();
    if (this.take('?', true)) {
      const yes = this.nested(() => this.expression());
      this.expect(':');
      const other = this.expression();
      this.real(yes);
      this.real(other);
      return value(`${this.tight(this.condition(condition), 2)} ? ${this.tight(yes, 2)} : ${this.tight(other, 1)}`, this.common(yes, other), { level: 1 });
    }
    if (this.take('?:')) {
      const other = this.real(this.expression());
      const type = this.common(condition, other);
      const tested = this.condition(condition);
      if (tested === condition) return value(`${this.tight(condition, 2)} || ${this.tight(other, 2)}`, type, { level: 2 });
      return value(`${this.tight(tested, 2)} ? ${this.tight(condition, 2)} : ${this.tight(other, 1)}`, type, { level: 1 });
    }
    return condition;
  }

  common(a: Value, b: Value): Type {
    if (a.type === b.type) return a.type;
    if (numeric(a.type) && numeric(b.type)) return 'number';
    if (a.type === 'null') return b.type;
    if (b.type === 'null') return a.type;
    return 'unknown';
  }

  or(): Value {
    let left = this.and();
    while (this.take('||')) left = value(`${this.tight(this.condition(left), 2)} || ${this.tight(this.condition(this.and()), 3)}`, 'boolean', { level: 2 });
    return left;
  }

  and(): Value {
    let left = this.equality();
    while (this.take('&&')) left = value(`${this.tight(this.condition(left), 3)} && ${this.tight(this.condition(this.equality()), 4)}`, 'boolean', { level: 3 });
    return left;
  }

  equality(): Value {
    let left = this.comparison();
    while (this.is('==') || this.is('!=')) {
      const equal = this.token.value === '==';
      this.at += 1;
      left = this.equals(left, this.comparison(), equal);
    }
    if (this.is('=~') || this.is('==~') || this.is('<=>')) this.fail(`the operator "${this.token.value}" is not supported`);
    return left;
  }

  equals(left: Value, right: Value, equal: boolean): Value {
    this.real(left);
    this.real(right);
    const withNull = left.type === 'null' || right.type === 'null';
    const plain = (type: Type) => ['string', 'char', 'int', 'number', 'boolean', 'uuid', 'unknown'].includes(type);
    if (!withNull && !(plain(left.type) && plain(right.type))) this.fail(`comparing a ${plain(left.type) ? right.type : left.type} with == is not supported`);
    const operator = `${equal ? '=' : '!'}=${withNull ? '' : '='}`;
    return value(`${this.tight(left, 5)} ${operator} ${this.tight(right, 5)}`, 'boolean', { level: 4 });
  }

  comparison(): Value {
    const left = this.sum();
    if (this.is('..')) {
      this.at += 1;
      const right = this.sum();
      if (left.type !== 'int' || right.type !== 'int') this.fail('only ranges of whole numbers are supported');
      return value(`${this.use('range')}(${left.code}, ${right.code})`, 'list', { item: 'int', detail: 'range', values: [left, right] });
    }
    const operator = this.token.value;
    if (this.is('<') || this.is('>') || this.is('<=') || this.is('>=')) {
      this.at += 1;
      const right = this.sum();
      const comparable = (item: Value) => numeric(item.type) || item.type === 'unknown';
      if (!comparable(left) || !comparable(right)) this.fail(`"${operator}" is supported for numbers only`);
      return value(`${this.tight(left, 6)} ${operator} ${this.tight(right, 6)}`, 'boolean', { level: 5 });
    }
    if (this.isWord('instanceof') || (this.isWord('in') && !this.token.newLine)) this.fail(`"${this.token.value}" is not supported`);
    return left;
  }

  sum(): Value {
    let left = this.product();
    while (this.is('+') || this.is('-')) {
      const operator = this.token.value;
      this.at += 1;
      left = this.arithmetic(left, operator, this.product());
    }
    return left;
  }

  product(): Value {
    let left = this.unary();
    while (this.is('*') || this.is('/') || this.is('%')) {
      const operator = this.token.value;
      this.at += 1;
      left = this.arithmetic(left, operator, this.unary());
    }
    return left;
  }

  arithmetic(left: Value, operator: string, right: Value): Value {
    const texts = [left, right].some((item) => item.type === 'string' || item.type === 'builder');
    if (operator === '+' && texts) {
      const [a, b] = [this.textPart(left), this.textPart(right)];
      const constant = left.constant !== undefined && right.constant !== undefined ? left.constant + right.constant : undefined;
      return value(`${this.tight(a, 6)} + ${this.tight(b, 7)}`, 'string', { level: 6, constant });
    }
    if (operator === '*' && left.type === 'string' && right.type === 'int') return value(`${this.tight(left, 9)}.repeat(${right.code})`, 'string');
    if ((operator === '+' || operator === '-') && left.type === 'date' && right.type === 'int') return this.shift(left, right, 'Days', operator === '+' ? 1 : -1);
    const usable = (item: Value) => numeric(item.type) || (item.type === 'unknown' && operator !== '+');
    if (!usable(left) || !usable(right)) {
      const odd = usable(left) ? right : left;
      this.real(odd);
      this.fail(odd.type === 'unknown' ? '"+" with a value whose type is not known is not supported: declare it as String or int' : `"${operator}" with a ${odd.type} is not supported`);
    }
    const level = operator === '+' || operator === '-' ? 6 : 7;
    const code = `${this.tight(left, level)} ${operator} ${this.tight(right, level + 1)}`;
    const ints = left.type === 'int' && right.type === 'int';
    // Java divides whole numbers into a whole number; Groovy does not.
    if (operator === '/' && !this.groovy) {
      if (left.type === 'unknown' || right.type === 'unknown') this.fail('"/" with a value whose type is not known is not supported');
      if (ints) return value(`Math.trunc(${code})`, 'int');
    }
    return value(code, ints && operator !== '/' ? 'int' : 'number', { level });
  }

  unary(): Value {
    if (this.is('!')) {
      this.at += 1;
      return value(`!${this.tight(this.condition(this.unary()), 8)}`, 'boolean', { level: 8 });
    }
    if (this.is('-') || this.is('+')) {
      const sign = this.token.value;
      this.at += 1;
      const item = this.unary();
      if (!numeric(item.type)) this.fail(`"${sign}" with a ${item.type} is not supported`);
      return value(`${sign}${this.tight(item, 9).replace(/^\((\d[\w.]*)\)$/, '$1')}`, item.type, { level: 8 });
    }
    // (int) x
    if (this.is('(', true) && this.tokens[this.at + 1].kind === 'id' && this.tokens[this.at + 2].value === ')' && TYPE_NAMES[this.tokens[this.at + 1].value]) {
      const type = TYPE_NAMES[this.tokens[this.at + 1].value];
      const next = this.tokens[this.at + 3];
      if (next.kind !== 'op' || next.value === '(') {
        this.at += 3;
        return this.cast(this.unary(), type);
      }
    }
    let item = this.postfix(this.primary());
    while (this.isWord('as') && !this.token.newLine) {
      this.at += 1;
      const name = this.word();
      item = this.cast(item, TYPE_NAMES[name] ?? this.fail(`"as ${name}" is not supported`));
      if (this.is('[')) this.fail('"as" with an array is not supported');
    }
    return item;
  }

  cast(item: Value, type: Type): Value {
    if (type === 'int') {
      if (item.type === 'char') this.fail('a character used as a number is not supported');
      return this.int(item);
    }
    if (type === 'number') return { ...this.number(item), type: 'number' };
    if (type === 'string') return this.text(item);
    return this.coerce(item, type);
  }

  /** The text of a string token: a literal, or a template when it has values in it. */
  string(token: Token): Value {
    if (token.parts.every((part) => 'text' in part)) {
      const constant = token.parts.map((part) => ('text' in part ? part.text : '')).join('');
      return value(quote(constant), 'string', { constant });
    }
    const values = token.parts.map((part): Value => {
      if ('text' in part) return value(quote(part.text), 'string', { constant: part.text });
      if ('variable' in part) {
        if (!part.variable.startsWith('__')) {
          const local = this.local(part.variable);
          return local ? this.read(local) : this.getVar(value(quote(part.variable), 'string'));
        }
        return this.jmeterFunction(part.variable, token);
      }
      if (part.code.startsWith('__')) return this.jmeterFunction(part.code, token);
      return this.embedded(part.code, token.line);
    });
    if (values.length === 1) return this.text(values[0]);
    const code = token.parts
      .map((part, index) => ('text' in part ? JSON.stringify(part.text).slice(1, -1).replace(/\\"/g, '"').replace(/`/g, '\\`').replace(/\$\{/g, '\\${') : `\${${this.textPart(values[index]).code}}`))
      .join('');
    return value(`\`${code}\``, 'string');
  }

  /** An expression inside a text ("${user.name}"). */
  embedded(source: string, line: number): Value {
    const { tokens, at, nesting } = this;
    this.tokens = tokenize(source, this.groovy, line);
    this.at = 0;
    this.nesting = 1;
    const item = this.real(this.expression());
    if (this.token.kind !== 'end') this.fail(`"\${${source}}" is not supported`);
    this.tokens = tokens;
    this.at = at;
    this.nesting = nesting;
    return item;
  }

  /** ${__time()} and the like, which JMeter fills in before the script runs. */
  jmeterFunction(source: string, token: Token): Value {
    const call = /^(__\w+)(?:\((.*)\))?$/s.exec(source.trim());
    const args = (call?.[2] ?? '').split(',').map((item) => item.trim());
    if (call?.[1] === '__UUID') return value('crypto.randomUUID()', 'string');
    if (call?.[1] === '__time') {
      if (!args[0]) return value('Date.now()', 'int');
      if (args[0] === '/1000') return value('Math.floor(Date.now() / 1000)', 'int');
      return this.format(value('new Date()', 'date'), this.pattern(value('', 'string', { constant: args[0] })));
    }
    if (call?.[1] === '__Random' && /^-?\d+$/.test(args[0]) && /^-?\d+$/.test(args[1] ?? '')) return value(`${this.use('randomInt')}(${args[0]}, ${Number(args[1]) + 1})`, 'int');
    throw new Unsupported(`the JMeter function ${call?.[1] ?? source} is not supported`, token.line);
  }

  read(local: Local): Value {
    return { ...local.value, code: local.name, level: 9 };
  }

  primary(): Value {
    const token = this.token;
    if (token.kind === 'number') {
      this.at += 1;
      return value(token.value, /^(?:0[xX].*|\d+)$/.test(token.value) ? 'int' : 'number');
    }
    if (token.kind === 'string') {
      this.at += 1;
      return this.string(token);
    }
    if (token.kind === 'op') {
      if (token.value === '(') {
        this.at += 1;
        const item = this.nested(() => this.expression());
        this.expect(')');
        return item;
      }
      if (token.value === '[') return this.listOrMap();
      if (token.value === '{') return this.closure();
      if (token.value === '/') this.fail('/regular expressions/ are not supported');
      this.fail(`"${token.value}" is not supported here`);
    }
    if (token.kind === 'end') this.fail('the script ends too early');
    const name = this.word();
    if (name === 'null') return value('null', 'null');
    if (name === 'true' || name === 'false') return value(name, 'boolean');
    if (name === 'new') return this.construct();
    const local = this.local(name);
    if (local) return PHANTOMS.has(local.value.type) ? local.value : this.read(local);
    if (this.functions.has(name) && this.is('(')) {
      const args = this.args().map((item) => this.real(item).code);
      return value(`${TAKEN.has(name) ? `${name}_` : name}(${args.join(', ')})`, this.functions.get(name)!);
    }
    if (name === 'vars') return phantom('vars', { detail: 'vars' });
    if (name === 'log') return phantom('log', { detail: 'log' });
    if (name === 'sampler') return phantom('sampler', { detail: 'sampler' });
    if (['java', 'javax', 'groovy', 'org', 'com'].includes(name) && this.is('.')) return phantom('class', { detail: this.className(name) });
    if (/^[A-Z]/.test(name)) return phantom('class', { detail: name });
    if (KEYWORDS.has(name)) this.at -= 1;
    return this.fail(
      ['props', 'ctx', 'prev', 'args', 'Parameters', 'OUT', 'SampleResult'].includes(name) ? `JMeter's "${name}" is not available in the app` : `"${name}" is not known here`,
    );
  }

  /** The class of a full name (java.util.UUID → UUID). */
  className(first: string): string {
    let name = first;
    while (!/^[A-Z]/.test(name)) {
      this.expect('.');
      name = this.word();
    }
    return name;
  }

  args(): Value[] {
    this.expect('(');
    const items = this.nested(() => {
      const list: Value[] = [];
      while (!this.is(')')) {
        if (this.tokens[this.at + 1].value === ':' && this.token.kind === 'id') this.fail('named arguments are not supported');
        list.push(this.expression());
        if (!this.take(',')) break;
      }
      return list;
    });
    this.expect(')');
    return items;
  }

  listOrMap(): Value {
    this.expect('[');
    const result = this.nested((): Value => {
      if (this.is(':')) {
        this.at += 1;
        return value('{}', 'map');
      }
      const next = this.tokens[this.at + 1];
      if ((this.token.kind === 'id' || this.token.kind === 'string' || this.token.kind === 'number') && next.kind === 'op' && next.value === ':') {
        const entries: string[] = [];
        while (!this.is(']')) {
          const key = this.token;
          if (key.kind === 'op' || key.kind === 'end') this.fail('this map key is not supported');
          this.at += 1;
          const text = key.kind === 'string' ? this.string(key) : value(quote(key.value), 'string', { constant: key.value });
          this.expect(':');
          const item = this.real(this.expression());
          const name = text.constant === undefined ? `[${text.code}]` : text.constant === '__proto__' ? this.fail('this map key is not supported') : /^[A-Za-z_]\w*$/.test(text.constant) ? text.constant : text.code;
          entries.push(`${name}: ${item.type === 'uuid' ? this.text(item).code : item.code}`);
          if (!this.take(',')) break;
        }
        return value(`{ ${entries.join(', ')} }`, 'map');
      }
      const items: Value[] = [];
      while (!this.is(']')) {
        items.push(this.real(this.expression()));
        if (!this.take(',')) break;
      }
      const item = items.length && items.every((entry) => entry.type === items[0].type) ? items[0].type : 'unknown';
      return value(`[${items.map((entry) => entry.code).join(', ')}]`, 'list', { item });
    });
    this.expect(']');
    return result;
  }

  construct(): Value {
    let name = this.word();
    if (!/^[A-Z]/.test(name) && this.is('.')) name = this.className(name);
    this.generics();
    if (this.is('[')) {
      this.at += 1;
      const size = this.nested(() => this.expression());
      this.expect(']');
      const item = TYPE_NAMES[name] ?? 'unknown';
      if (this.is('[') || size.type !== 'int') this.fail('this array is not supported');
      return value(`new Array(${size.code}).fill(${numeric(item) ? '0' : item === 'boolean' ? 'false' : 'null'})`, 'list', { item });
    }
    const args = this.args();
    const [first] = args;
    switch (name) {
      case 'Random':
      case 'SecureRandom':
        if (args.length) this.fail(`${name} with a seed is not supported`);
        return phantom('random');
      case 'Date':
        if (args.length > 1 || (first && first.type !== 'int')) this.fail('this kind of Date is not supported');
        return value(`new Date(${first?.code ?? ''})`, 'date');
      case 'SimpleDateFormat':
        return phantom('formatter', { detail: this.pattern(first) });
      case 'JsonSlurper':
      case 'JsonSlurperClassic':
        if (args.length) break;
        return phantom('slurper');
      case 'JsonBuilder':
        if (args.length !== 1) break;
        return phantom('jsonText', { values: [this.real(first)] });
      case 'StringBuilder':
      case 'StringBuffer':
        return value(first && first.type !== 'int' ? this.text(first).code : "''", 'builder');
      case 'String':
        return first ? this.text(first) : value("''", 'string');
      case 'ArrayList':
      case 'LinkedList':
        if (args.length) break;
        return value('[]', 'list', { item: 'unknown' });
      case 'HashMap':
      case 'LinkedHashMap':
      case 'TreeMap':
        if (args.length) break;
        return value('{}', 'map');
      case 'Header':
        if (args.length !== 2) break;
        return phantom('header', { values: args.map((item) => this.text(item)) });
      default:
        if (/(?:Exception|Error)$/.test(name) && args.length <= 1) return value(`new Error(${first ? this.text(first).code : quote(name)})`, 'error');
    }
    return this.fail(`the Java class "${name}" is not supported${args.length ? ' this way' : ''}`);
  }

  /** <String, Object> after a class name. */
  generics() {
    if (!this.is('<')) return;
    let depth = 0;
    do {
      const token = this.token;
      if (token.value === '<') depth += 1;
      else if (token.value === '>') depth -= 1;
      else if (token.value === '>>>' || token.kind === 'end') this.fail('these generics are not supported');
      this.at += 1;
    } while (depth > 0);
  }

  postfix(start: Value): Value {
    let item = start;
    for (;;) {
      const token = this.token;
      if (token.kind !== 'op') return item;
      // A line may start with ".method()".
      if ((token.value === '.' || token.value === '?.') && this.tokens[this.at + 1].kind === 'id') {
        this.at += 1;
        const name = this.word();
        const safe = token.value === '?.';
        if (this.is('(') || (this.is('{') && this.groovy && this.closureMethod(name))) {
          const args = this.is('(') ? this.args() : [];
          if (this.is('{') && this.groovy && this.closureMethod(name)) args.push(this.closure());
          if (safe) {
            const local = value('$safe', item.type, { item: item.item });
            const code = this.real(this.method(local, name, args)).code;
            const found = code.startsWith('$safe.') && !code.slice(1).includes('$safe') ? code.slice(6) : this.fail(`"?.${name}()" is not supported`);
            const result = this.method(local, name, args);
            item = value(`${this.tight(item, 9)}?.${found}`, result.type, { item: result.item });
          } else item = this.method(item, name, args);
        } else item = this.property(item, name, safe);
      } else if (this.is('[')) {
        this.at += 1;
        const index = this.nested(() => this.expression());
        this.expect(']');
        item = this.index(item, index);
      } else return item;
    }
  }

  closureMethod(name: string) {
    return ['each', 'eachWithIndex', 'collect', 'findAll', 'find', 'any', 'every', 'times'].includes(name);
  }

  index(item: Value, index: Value): Value {
    const type: Type = item.type === 'string' ? 'string' : item.type === 'list' ? (item.item ?? 'unknown') : 'unknown';
    if (index.detail === 'range' && item.type === 'string') {
      const [from, to] = index.values!;
      if (from.code.startsWith('-') || to.code.startsWith('-')) this.fail('ranges that count from the end are not supported');
      return value(`${this.tight(item, 9)}.slice(${from.code}, ${/^\d+$/.test(to.code) ? Number(to.code) + 1 : `${this.tight(to, 6)} + 1`})`, 'string');
    }
    if (!['string', 'list', 'map', 'unknown'].includes(item.type)) {
      this.real(item);
      this.fail(`[ ] on a ${item.type} is not supported`);
    }
    if (item.type !== 'map' && index.type === 'int') {
      if (/^-\d+$/.test(index.code)) return value(`${this.tight(item, 9)}.at(${index.code})`, type);
    } else if (item.type === 'string' || item.type === 'list') this.fail('only whole numbers are supported in [ ]');
    return value(`${this.tight(item, 9)}[${this.real(index).code}]`, type);
  }

  property(item: Value, name: string, safe: boolean): Value {
    const getter = `get${name[0].toUpperCase()}${name.slice(1)}`;
    switch (item.type) {
      case 'map':
      case 'unknown':
        return value(`${this.tight(item, 9)}${safe ? '?.' : '.'}${name}`, 'unknown');
      case 'list':
        if (name === 'length') return value(`${this.tight(item, 9)}.length`, 'int');
        break;
      case 'date':
        if (name === 'time') return this.method(item, getter, []);
        break;
      case 'localDate':
      case 'localDateTime':
      case 'instant':
      case 'error':
      case 'sampler':
      case 'arguments':
      case 'argument':
        return this.method(item, getter, []);
      case 'class':
        break;
    }
    return this.fail(item.type === 'class' ? `"${item.detail}.${name}" is not supported` : `the property "${name}" of ${item.detail ?? `a ${item.type}`} is not supported`);
  }

  // --- Methods --------------------------------------------------------------

  method(item: Value, name: string, args: Value[]): Value {
    const count = args.length;
    const [first, second] = args;
    const result =
      item.type === 'class'
        ? this.staticMethod(item.detail!, name, args)
        : item.type === 'string' || item.type === 'char' || item.type === 'uuid'
          ? this.textMethod(item, name, args)
          : item.type === 'list'
            ? this.listMethod(item, name, args)
            : item.type === 'unknown'
              ? this.unknownMethod(item, name, args)
              : this.otherMethod(item, name, args);
    if (result) return result;
    if (name === 'toString' && count === 0) return this.text(item);
    if (name === 'equals' && count === 1 && second === undefined) return this.equals(item, first, true);
    const owner = item.type === 'class' ? item.detail : (item.detail ?? `a ${item.type}`);
    return this.fail(`${owner}: "${name}(${count ? '…' : ''})" is not supported`);
  }

  staticMethod(owner: string, name: string, args: Value[]): Value | null {
    const [first, second] = args;
    const count = args.length;
    switch (`${owner}.${name}/${count}`) {
      case 'UUID.randomUUID/0':
        return value('crypto.randomUUID()', 'uuid');
      case 'System.currentTimeMillis/0':
        return value('Date.now()', 'int');
      case 'Thread.sleep/1':
        return this.fail('Thread.sleep is not supported: use a delay step in the scenario');
      case 'ThreadLocalRandom.current/0':
        return phantom('random');
      case 'Math.random/0':
        return value('Math.random()', 'number');
      case 'Math.abs/1':
        return value(`Math.abs(${this.number(first).code})`, this.number(first).type);
      case 'Math.round/1':
      case 'Math.floor/1':
      case 'Math.ceil/1':
        return value(`Math.${name}(${this.number(first).code})`, name === 'round' ? 'int' : 'number');
      case 'Math.min/2':
      case 'Math.max/2':
        return value(`Math.${name}(${this.number(first).code}, ${this.number(second).code})`, first.type === 'int' && second.type === 'int' ? 'int' : 'number');
      case 'Integer.parseInt/1':
      case 'Integer.valueOf/1':
      case 'Long.parseLong/1':
      case 'Long.valueOf/1':
      case 'Character.getNumericValue/1':
        return this.int(first);
      case 'Double.parseDouble/1':
      case 'Double.valueOf/1':
        return { ...this.number(first), type: 'number' };
      case 'String.valueOf/1':
      case 'Integer.toString/1':
      case 'Long.toString/1':
        return this.text(first);
      case 'JsonOutput.toJson/1':
        return value(`JSON.stringify(${this.json(first)})`, 'string');
      case 'JsonOutput.prettyPrint/1':
        return value(`JSON.stringify(JSON.parse(${this.text(first).code}), null, 4)`, 'string');
      case 'LocalDate.now/0':
        return value('new Date()', 'localDate');
      case 'LocalDateTime.now/0':
        return value('new Date()', 'localDateTime');
      case 'Instant.now/0':
        return value('new Date()', 'instant');
      case 'LocalDate.of/3':
        return value(`new Date(${this.int(args[0]).code}, ${this.tight(this.int(args[1]), 6)} - 1, ${this.int(args[2]).code})`, 'localDate');
      case 'DateTimeFormatter.ofPattern/1':
        return phantom('formatter', { detail: this.pattern(first) });
      case 'RandomStringUtils.randomNumeric/1':
        return value(`${this.use('randomText')}(${this.int(first).code}, '0123456789')`, 'string');
      case 'RandomStringUtils.randomAlphabetic/1':
        return value(`${this.use('randomText')}(${this.int(first).code}, '${LETTERS}')`, 'string');
      case 'RandomStringUtils.randomAlphanumeric/1':
        return value(`${this.use('randomText')}(${this.int(first).code}, '${LETTERS}0123456789')`, 'string');
      case 'Base64.getEncoder/0':
        return phantom('encoder');
      case 'URLEncoder.encode/1':
      case 'URLEncoder.encode/2':
        return value(`encodeURIComponent(${this.text(first).code}).replaceAll('%20', '+')`, 'string');
      case 'Arrays.asList/1':
        if (first.type === 'list') return first;
    }
    if (owner === 'Arrays' && name === 'asList') return value(`[${args.map((item) => this.real(item).code).join(', ')}]`, 'list', { item: args.every((item) => item.type === first?.type) ? first?.type : 'unknown' });
    if (owner === 'String' && name === 'format' && first?.constant !== undefined) return this.formatted(first.constant, args.slice(1));
    return null;
  }

  /** String.format with %s and %d. */
  formatted(pattern: string, args: Value[]): Value {
    let used = 0;
    const parts = pattern.split(/(%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[a-zA-Z%])/).filter(Boolean).map((part) => {
      if (!part.startsWith('%')) return quote(part);
      if (part === '%%') return "'%'";
      const spec = /^%(0?)(\d*)([sd])$/.exec(part) ?? this.fail(`the format "${part}" is not supported`);
      const item = args[used] ?? this.fail('String.format has too few values');
      used += 1;
      if (spec[3] === 'd' && item.type !== 'int') this.fail(`the format "${part}" with a ${item.type} is not supported`);
      const text = this.text(item);
      return spec[2] ? `${this.tight(text, 9)}.padStart(${Number(spec[2])}, '${spec[1] || ' '}')` : this.tight(text, 7);
    });
    // Starts with a text, so that "+" always joins.
    return value(parts.length ? parts.join(' + ') : "''", 'string', { level: parts.length > 1 ? 6 : 8 });
  }

  /** A value as JSON.stringify writes it like JsonOutput does. */
  json(item: Value): string {
    if (['date', 'localDate', 'localDateTime', 'instant'].includes(item.type)) this.fail(`a ${item.type} written as JSON is not supported`);
    return this.real(item).code;
  }

  /** A Java regular expression, when it means the same in JavaScript. */
  regex(item: Value, whole = false): string {
    const source = item.constant;
    if (source === undefined || /\(\?[a-z<]|[+*?}]\+|\\[QEAzZGpPhHR]|&&/.test(source)) return this.fail('this regular expression is not supported');
    const text = whole ? `^(?:${source})$` : source;
    try {
      new RegExp(text);
    } catch {
      this.fail('this regular expression is not supported');
    }
    return `new RegExp(${quote(text)}${whole ? '' : ", 'g'"})`;
  }

  textMethod(item: Value, name: string, args: Value[]): Value | null {
    const own = () => this.tight(item, 9);
    const [first, second] = args;
    const text = (arg: Value) => this.text(arg).code;
    const replacement = (arg: Value) => (arg.constant !== undefined && !arg.constant.includes('$') ? arg.code : `() => ${text(arg)}`);
    if (item.type === 'uuid' && name !== 'toString') return null;
    switch (`${name}/${args.length}`) {
      case 'length/0':
      case 'size/0':
        return value(`${own()}.length`, 'int');
      case 'trim/0':
      case 'toUpperCase/0':
      case 'toLowerCase/0':
        return value(`${own()}.${name}()`, 'string');
      case 'substring/1':
      case 'substring/2':
        return value(`${own()}.substring(${args.map((arg) => this.int(arg).code).join(', ')})`, 'string');
      case 'startsWith/1':
      case 'endsWith/1':
        return value(`${own()}.${name}(${text(first)})`, 'boolean');
      case 'contains/1':
        return value(`${own()}.includes(${text(first)})`, 'boolean');
      case 'indexOf/1':
      case 'lastIndexOf/1':
        return value(`${own()}.${name}(${text(first)})`, 'int');
      case 'charAt/1':
        return value(`${own()}.charAt(${this.int(first).code})`, 'char');
      case 'concat/1':
        return value(`${own()} + ${this.tight(this.text(first), 7)}`, 'string', { level: 6 });
      case 'replace/2':
        return value(`${own()}.replaceAll(${text(first)}, ${replacement(second)})`, 'string');
      case 'replaceAll/2':
      case 'replaceFirst/2': {
        if (second.constant === undefined || /[$\\]/.test(second.constant)) this.fail(`${name} with this replacement is not supported`);
        const regex = this.regex(first);
        return value(`${own()}.replace(${name === 'replaceAll' ? regex : regex.replace(/, 'g'\)$/, ')')}, ${second.code})`, 'string');
      }
      case 'matches/1':
        return value(`${this.regex(first, true)}.test(${item.code})`, 'boolean');
      case 'split/1': {
        const plain = first.constant?.replace(/^\\(?=[^\w\s])/, '');
        const simple = plain !== undefined && plain.length > 0 && (plain.length < (first.constant?.length ?? 0) ? plain.length === 1 : !/[\\^$.|?*+()[\]{}]/.test(plain));
        // Java leaves out empty parts at the end.
        return value(`${own()}.split(${simple ? quote(plain) : this.regex(first)})`, 'list', { item: 'string' });
      }
      case 'isEmpty/0':
        return value(`${own()} === ''`, 'boolean', { level: 4 });
      case 'isBlank/0':
        return value(`${own()}.trim() === ''`, 'boolean', { level: 4 });
      case 'equalsIgnoreCase/1':
        return value(`${own()}.toLowerCase() === ${this.tight(this.text(first), 9)}.toLowerCase()`, 'boolean', { level: 4 });
      case 'padLeft/1':
      case 'padLeft/2':
      case 'padRight/1':
      case 'padRight/2':
        return value(`${own()}.${name === 'padLeft' ? 'padStart' : 'padEnd'}(${this.int(first).code}${second ? `, ${text(second)}` : ''})`, 'string');
      case 'toInteger/0':
      case 'toLong/0':
        return this.int(item);
      case 'toDouble/0':
      case 'toBigDecimal/0':
        return { ...this.number(item), type: 'number' };
      case 'reverse/0':
        return value(`[...${item.code}].reverse().join('')`, 'string');
      case 'capitalize/0':
        return value(`${own()}.replace(/^./, (letter) => letter.toUpperCase())`, 'string');
      case 'toString/0':
        return { ...item, type: 'string' };
      case 'getBytes/0':
      case 'getBytes/1':
        if (first && !/^utf-?8$/i.test(first.constant ?? '')) this.fail('only UTF-8 text is supported in getBytes');
        return phantom('bytes', { values: [item] });
    }
    return null;
  }

  /** A closure as an arrow function. */
  arrow(item: Value | undefined, parameters: Type[], needsResult: boolean): string {
    const closure = item?.closure ?? this.fail('only a { closure } is supported here');
    const names = closure.parameters.length ? closure.parameters : ['it'];
    if (names.length > parameters.length) this.fail('this closure has more parameters than are supported');
    const { at, nesting } = this;
    this.at = closure.start;
    const returns = this.returns;
    this.returns = null;
    const code = this.nested(
      () =>
        this.inScope(() => {
          const locals = names.map((name, index) => {
            // An inner "it" hides the outer one.
            const local: Local = { name: TAKEN.has(name) ? `${name}_` : name, value: value(name, parameters[index]), declared: null };
            this.scopes[this.scopes.length - 1].set(name, local);
            return local.name;
          });
          const lines = this.block(needsResult);
          const head = `(${locals.join(', ')}) => `;
          const only = lines.length === 1 && needsResult ? /^return (.*);$/s.exec(lines[0]) : null;
          return only ? `${head}${only[1].startsWith('{') ? `(${only[1]})` : only[1]}` : `${head}{\n${indent(lines)}\n}`;
        }),
      0,
    );
    this.returns = returns;
    this.at = at;
    this.nesting = nesting;
    return code;
  }

  listMethod(item: Value, name: string, args: Value[]): Value | null {
    const own = () => this.tight(item, 9);
    const type = item.item ?? 'unknown';
    const [first] = args;
    const test = () => this.arrow(first, [type], true);
    switch (`${name}/${args.length}`) {
      case 'size/0':
        return value(`${own()}.length`, 'int');
      case 'isEmpty/0':
        return value(`${own()}.length === 0`, 'boolean', { level: 4 });
      case 'get/1':
      case 'getAt/1':
        return this.index(item, first);
      case 'first/0':
        return value(`${own()}[0]`, type);
      case 'last/0':
        return value(`${own()}.at(-1)`, type);
      case 'add/1':
        return value(`${own()}.push(${this.real(first).code})`, 'void');
      case 'contains/1':
        return value(`${own()}.includes(${this.real(first).code})`, 'boolean');
      case 'join/0':
      case 'join/1':
        if (!['string', 'char', 'int', 'number', 'uuid'].includes(type) && type !== 'unknown') this.fail(`join of a list of ${type} is not supported`);
        return value(`${own()}.join(${first ? this.text(first).code : "''"})`, 'string');
      case 'reverse/0':
        return value(`[...${item.code}].reverse()`, 'list', { item: type });
      case 'sum/0':
        if (!numeric(type)) return null;
        return value(`${own()}.reduce((total, entry) => total + entry, 0)`, type);
      case 'each/1':
        return value(`${own()}.forEach(${this.arrow(first, [type], false)})`, 'void');
      case 'eachWithIndex/1':
        return value(`${own()}.forEach(${this.arrow(first, [type, 'int'], false)})`, 'void');
      case 'collect/1':
        return value(`${own()}.map(${test()})`, 'list', { item: 'unknown' });
      case 'findAll/1':
        return value(`${own()}.filter(${test()})`, 'list', { item: type });
      case 'find/1':
        return value(`${own()}.find(${test()})`, type);
      case 'any/1':
        return value(`${own()}.some(${test()})`, 'boolean');
      case 'every/1':
        return value(`${own()}.every(${test()})`, 'boolean');
    }
    return null;
  }

  /** A value read from JSON or passed to a function: what the method is called decides what it must be. */
  unknownMethod(item: Value, name: string, args: Value[]): Value | null {
    if (name === 'toString' && !args.length) return this.text(item);
    if (name === 'size' && !args.length) return value(`${this.use('sizeOf')}(${item.code})`, 'int');
    if (name === 'isEmpty' && !args.length) return value(`${this.use('sizeOf')}(${item.code}) === 0`, 'boolean', { level: 4 });
    if (['each', 'eachWithIndex', 'collect', 'findAll', 'find', 'any', 'every', 'add', 'join', 'first', 'last'].includes(name)) return this.listMethod({ ...item, type: 'list', item: 'unknown' }, name, args);
    if (name === 'put' || name === 'get' || name === 'containsKey' || name === 'remove') return this.otherMethod({ ...item, type: 'map' }, name, args);
    if (name === 'contains' || name === 'reverse' || name === 'indexOf') return null;
    return this.textMethod({ ...item, type: 'string' }, name, args);
  }

  otherMethod(item: Value, name: string, args: Value[]): Value | null {
    const [first, second, third] = args;
    const own = () => this.tight(item, 9);
    const call = `${name}/${args.length}`;
    switch (item.type) {
      case 'vars':
        if (call === 'get/1') return this.getVar(first);
        if (call === 'put/2') return value(`${this.use('setVar')}(${this.text(first).code}, ${this.text(second).code})`, 'void');
        break;
      case 'log':
        if (/^(?:info|warn|error|debug)$/.test(name) && args.length === 1) return value(`console.${name}(${this.real(first).code})`, 'void');
        break;
      case 'map':
        if (call === 'get/1') return value(`${own()}[${this.real(first).code}]`, 'unknown');
        if (call === 'put/2') return value(`${own()}[${this.real(first).code}] = ${this.real(second).code}`, 'void');
        if (call === 'containsKey/1') return value(`Object.hasOwn(${item.code}, ${this.real(first).code})`, 'boolean');
        if (call === 'remove/1') return value(`delete ${own()}[${this.real(first).code}]`, 'void');
        if (call === 'size/0') return value(`Object.keys(${item.code}).length`, 'int');
        if (call === 'isEmpty/0') return value(`Object.keys(${item.code}).length === 0`, 'boolean', { level: 4 });
        break;
      case 'random': {
        const randomInt = () => this.use('randomInt');
        if (call === 'nextInt/1') return value(`${randomInt()}(0, ${this.int(first).code})`, 'int');
        if (call === 'nextInt/2' || call === 'nextLong/2') return value(`${randomInt()}(${this.int(first).code}, ${this.int(second).code})`, 'int');
        if (call === 'nextInt/0') return value(`${randomInt()}(-2147483648, 2147483648)`, 'int');
        if (call === 'nextDouble/0') return value('Math.random()', 'number');
        if (call === 'nextBoolean/0') return value('Math.random() < 0.5', 'boolean', { level: 5 });
        break;
      }
      case 'slurper':
        if (call === 'parseText/1') return value(`JSON.parse(${this.text(first).code})`, 'unknown');
        break;
      case 'jsonText':
        if (call === 'toString/0') return value(`JSON.stringify(${this.json(item.values![0])})`, 'string');
        if (call === 'toPrettyString/0') return value(`JSON.stringify(${this.json(item.values![0])}, null, 4)`, 'string');
        break;
      case 'formatter':
        if (call === 'format/1' && ['date', 'localDate', 'localDateTime'].includes(first.type)) return this.format(first, item.detail!);
        break;
      case 'bytes':
        if (call === 'encodeBase64/0') return value(`${this.use('base64')}(${item.values![0].code})`, 'string');
        break;
      case 'encoder':
        if (call === 'encodeToString/1' && first.type === 'bytes') return value(`${this.use('base64')}(${first.values![0].code})`, 'string');
        break;
      case 'builder':
        if (call === 'length/0') return value(`${own()}.length`, 'int');
        if (call === 'toString/0') return { ...item, type: 'string' };
        break;
      case 'error':
        if (call === 'getMessage/0') return value(`${own()}.message`, 'string');
        break;
      case 'int':
      case 'number':
        if (call === 'toInteger/0' || call === 'intValue/0' || call === 'longValue/0' || call === 'toLong/0') return this.int(item);
        if (call === 'abs/0') return value(`Math.abs(${item.code})`, item.type);
        if (call === 'intdiv/1') return value(`Math.trunc(${this.tight(item, 7)} / ${this.tight(this.number(first), 8)})`, 'int');
        if (call === 'times/1') return value(`Array.from({ length: ${item.code} }, (_, index) => index).forEach(${this.arrow(first, ['int'], false)})`, 'void');
        break;
      case 'date':
        if (call === 'getTime/0') return value(`${own()}.getTime()`, 'int');
        if (call === 'format/1') return this.format(item, this.pattern(first));
        if (call === 'plus/1' || call === 'minus/1') return this.shift(item, this.int(first), 'Days', name === 'plus' ? 1 : -1);
        break;
      case 'instant':
        if (call === 'toEpochMilli/0') return value(`${own()}.getTime()`, 'int');
        if (call === 'getEpochSecond/0') return value(`Math.floor(${item.code}.getTime() / 1000)`, 'int');
        if (call === 'plusSeconds/1' || call === 'minusSeconds/1') return this.shift(item, this.int(first), 'Seconds', name === 'plusSeconds' ? 1 : -1);
        break;
      case 'localDate':
      case 'localDateTime': {
        if (call === 'format/1') return this.format(item, first.type === 'formatter' ? first.detail! : this.pattern(first));
        const shift = /^(plus|minus)(Years|Months|Weeks|Days|Hours|Minutes|Seconds)$/.exec(name);
        if (shift && args.length === 1) return this.shift(item, this.int(first), shift[2], shift[1] === 'plus' ? 1 : -1);
        if (call === 'getYear/0') return value(`${own()}.getFullYear()`, 'int');
        if (call === 'getMonthValue/0') return value(`${own()}.getMonth() + 1`, 'int', { level: 6 });
        if (call === 'getDayOfMonth/0') return value(`${own()}.getDate()`, 'int');
        if (call === 'toLocalDate/0') return { ...item, type: 'localDate' };
        break;
      }
      case 'sampler':
        if (call === 'getArguments/0') return phantom('arguments', { detail: 'sampler.getArguments()' });
        if (call === 'getHeaderManager/0') return phantom('headers', { detail: 'sampler.getHeaderManager()' });
        if (call === 'getName/0') return value('tdp.info.requestName', 'string');
        if (call === 'setPostBodyRaw/1') return value('', 'void');
        // Without a name the value is the body.
        if ((call === 'addNonEncodedArgument/3' || call === 'addArgument/2') && first.constant === '' && (third === undefined || third.constant !== undefined)) return value(`tdp.request.body.update(${this.text(second).code})`, 'void');
        break;
      case 'arguments':
        if (call === 'getArgument/1' && first.code === '0') return phantom('argument', { detail: 'getArgument(0)' });
        if (call === 'removeAllArguments/0') return value('', 'void');
        break;
      case 'argument':
        if (call === 'getValue/0') return value(`${this.use('getBody')}()`, 'string');
        if (call === 'setValue/1') return value(`tdp.request.body.update(${this.text(first).code})`, 'void');
        break;
      case 'headers':
        if (call === 'add/1' && first.type === 'header') return value(`tdp.request.headers.add({ key: ${first.values![0].code}, value: ${first.values![1].code} })`, 'void');
        if (call === 'removeHeaderNamed/1') return value(`tdp.request.headers.remove(${this.text(first).code})`, 'void');
        break;
    }
    return null;
  }

  // --- Closures and statements ----------------------------------------------

  /** Skips a closure; it is converted once the types of its parameters are known. */
  closure(): Value {
    this.expect('{');
    const parameters: string[] = [];
    let start = this.at;
    let probe = this.at;
    while (this.tokens[probe].kind === 'id' || this.tokens[probe].value === ',') probe += 1;
    if (this.tokens[probe].value === '->') {
      for (let index = this.at; index < probe; index += 1) if (this.tokens[index].kind === 'id' && [',', '->'].includes(this.tokens[index + 1].value)) parameters.push(this.tokens[index].value);
      start = probe + 1;
    }
    this.at = start;
    let depth = 1;
    while (depth > 0) {
      if (this.token.kind === 'end') this.fail('a "{" is not closed');
      if (this.token.kind === 'op' && this.token.value === '{') depth += 1;
      else if (this.token.kind === 'op' && this.token.value === '}') depth -= 1;
      this.at += 1;
    }
    return phantom('closure', { closure: { parameters, start }, detail: '{ … }' });
  }

  /** Statements up to the closing "}" (taken). With `result`, the last one is the value. */
  block(result = false): string[] {
    const lines: string[] = [];
    let last = '';
    while (!this.is('}', true)) {
      if (this.token.kind === 'end') this.fail('a "}" is missing');
      const added = this.statement(result);
      lines.push(...added);
      if (added.length) last = added[added.length - 1];
    }
    this.at += 1;
    if (result && !/^return\b/.test(last)) this.fail('a closure that does not end with its result is not supported');
    return lines;
  }

  /** A block or a single statement after if, for, else… */
  body(): string {
    const lines = this.inScope(() => (this.take('{', true) ? this.nested(() => this.block(), 0) : this.nested(() => this.statement(), 0)));
    return lines.length ? `{\n${indent(lines)}\n}` : '{}';
  }

  endStatement() {
    if (this.take(';')) return;
    const token = this.token;
    if (token.newLine || token.kind === 'end' || (token.kind === 'op' && token.value === '}')) return;
    this.fail(`"${token.value || 'text'}" is not supported here`);
  }

  /** The type at the start of a declaration ("def", "final String", "List<String>"); null when it is not one. */
  declarationType(): { type: Type | null } | null {
    const start = this.at;
    let modifiers = 0;
    while (this.isWord('final') || this.isWord('def') || this.isWord('var') || this.isWord('static') || this.isWord('private') || this.isWord('public')) {
      this.at += 1;
      modifiers += 1;
    }
    let type: Type | null = null;
    const next = this.tokens[this.at + 1];
    if (this.token.kind === 'id' && !(KEYWORDS.has(this.token.value) && this.token.value !== 'void') && (next.kind === 'id' || next.value === '<' || next.value === '[' || next.value === '.') && !next.newLine) {
      const typeStart = this.at;
      let name = this.word();
      while (this.is('.') && this.tokens[this.at + 1].kind === 'id') {
        this.at += 1;
        name = this.word();
      }
      if (this.is('<') && /^[A-Z]/.test(name)) this.generics();
      type = TYPE_NAMES[name] ?? null;
      while (this.is('[') && this.tokens[this.at + 1].value === ']') {
        this.at += 2;
        type = 'list';
      }
      if (this.token.kind === 'id' && !this.token.newLine && !KEYWORDS.has(this.token.value)) return { type };
      this.at = typeStart;
      type = null;
    }
    if (modifiers && this.token.kind === 'id') return { type };
    this.at = start;
    return null;
  }

  /** One declared variable, after its type. */
  declaration(type: Type | null): string[] {
    const name = this.word();
    if (!this.take('=')) {
      const local = this.declare(name, value(name, type ?? 'unknown'), type);
      return [`let ${local.name} = ${numeric(type ?? 'unknown') ? '0' : 'null'};`];
    }
    const initial = this.coerce(this.expression(), type);
    if (PHANTOMS.has(initial.type)) {
      if (initial.type === 'closure' || this.assigned.has(name)) this.real(initial);
      this.declare(name, initial);
      return [];
    }
    if (initial.type === 'void') this.real(initial);
    const changes = this.assigned.has(name) || initial.type === 'builder';
    const known: Value = { code: name, level: 9, type: initial.type === 'null' ? (type ?? 'unknown') : initial.type, item: initial.item, constant: changes ? undefined : initial.constant };
    const local = this.declare(name, known, type);
    return [`${changes ? 'let' : 'const'} ${local.name} = ${initial.code};`];
  }

  define(): string[] {
    const name = this.word();
    this.expect('(');
    const returns = this.functions.get(name) ?? 'unknown';
    const lines = this.inScope(() => {
      const parameters: string[] = [];
      this.nested(() => {
        while (!this.is(')')) {
          const type = this.declarationType()?.type ?? null;
          const parameter = this.word();
          parameters.push(this.declare(parameter, value(parameter, type ?? 'unknown', { item: 'unknown' }), type).name);
          if (this.is('=')) this.fail('default parameter values are not supported');
          if (!this.take(',')) break;
        }
      });
      this.expect(')');
      this.expect('{');
      const outer = this.returns;
      this.returns = returns;
      const body = this.nested(() => this.block(returns !== 'void'), 0);
      this.returns = outer;
      return [`function ${TAKEN.has(name) ? `${name}_` : name}(${parameters.join(', ')}) {\n${indent(body)}\n}`];
    });
    return lines;
  }

  statement(result = false): string[] {
    if (this.take(';', true)) return [];
    const comments = this.token.comments;
    return [...comments, ...this.bare(result)];
  }

  bare(result: boolean): string[] {
    const token = this.token;
    if (token.kind === 'op' && token.value === '@') this.fail('annotations are not supported');
    if (token.kind === 'id') {
      switch (token.value) {
        case 'import': {
          const line = token.line;
          const text: string[] = [];
          while (this.token.kind !== 'end' && this.token.line === line && this.token.value !== ';') {
            text.push(this.token.value);
            this.at += 1;
          }
          if (text.includes('static') || text.includes('as')) this.fail('this kind of import is not supported');
          this.take(';');
          return [];
        }
        case 'if': {
          this.at += 1;
          const condition = this.bracketed(() => this.condition(this.expression()).code);
          let code = `if (${condition}) ${this.body()}`;
          this.take(';');
          if (this.isWord('else')) {
            this.at += 1;
            code += ` else ${this.isWord('if') ? this.bare(false).join('\n') : this.body()}`;
          }
          return [code];
        }
        case 'while': {
          this.at += 1;
          const condition = this.bracketed(() => this.condition(this.expression()).code);
          return [`while (${condition}) ${this.body()}`];
        }
        case 'for':
          this.at += 1;
          return this.inScope(() => this.loop());
        case 'return': {
          this.at += 1;
          const empty = this.token.newLine || this.is(';', true) || this.is('}', true) || this.token.kind === 'end';
          const code = empty ? 'return;' : `return ${this.result(this.expression()).code};`;
          this.endStatement();
          return [code];
        }
        case 'throw': {
          this.at += 1;
          const error = this.expression();
          if (error.type !== 'error') this.fail('only exceptions can be thrown');
          this.endStatement();
          return [`throw ${error.code};`];
        }
        case 'try':
          return this.attempt();
        case 'break':
        case 'continue':
          this.at += 1;
          this.endStatement();
          return [`${token.value};`];
        case 'println':
        case 'print':
          if (!this.local(token.value)) return this.logLine(token);
          break;
        case 'log':
          if (!this.local('log')) return this.logLine(token);
          break;
        case 'switch':
        case 'class':
        case 'interface':
        case 'enum':
        case 'assert':
        case 'do':
        case 'synchronized':
          this.fail(`"${token.value}" is not supported`);
      }
      const declaration = this.declarationType();
      if (declaration) {
        if (this.tokens[this.at + 1].value === '(' && this.functions.has(this.token.value)) return this.define();
        const lines = this.declaration(declaration.type);
        while (this.take(',')) lines.push(...this.declaration(declaration.type));
        this.endStatement();
        return lines;
      }
    }
    return this.expressionStatement(result);
  }

  bracketed<T>(run: () => T): T {
    this.expect('(');
    const item = this.nested(run);
    this.expect(')');
    return item;
  }

  /** What a function or closure gives back. */
  result(item: Value): Value {
    this.real(item);
    return this.returns ? this.coerce(item, this.returns === 'unknown' || this.returns === 'void' ? null : this.returns) : item;
  }

  loop(): string[] {
    const head = this.nested(() => {
      this.expect('(');
      const typed = this.declarationType();
      const name = this.token;
      const next = this.tokens[this.at + 1];
      if (name.kind === 'id' && (next.value === 'in' || next.value === ':')) {
        this.at += 2;
        const list = this.expression();
        if (list.type !== 'list' && list.type !== 'unknown') this.fail(`a loop over a ${list.type} is not supported`);
        const type = typed?.type ?? (list.type === 'list' ? (list.item ?? 'unknown') : 'unknown');
        const local = this.declare(name.value, value(name.value, type));
        return `${this.assigned.has(name.value) ? 'let' : 'const'} ${local.name} of ${list.code}`;
      }
      if (!typed) return this.fail('this kind of "for" is not supported');
      const [first] = this.declaration(typed.type);
      this.expect(';');
      const condition = this.condition(this.expression()).code;
      this.expect(';');
      return `${first} ${condition}; ${this.assignment(this.expression())}`;
    });
    this.expect(')');
    return [`for (${head}) ${this.body()}`];
  }

  attempt(): string[] {
    this.at += 1;
    let code = `try ${this.body()}`;
    if (!this.isWord('catch') && !this.isWord('finally')) this.fail('"try" without "catch" is not supported');
    if (this.isWord('catch')) {
      this.at += 1;
      code += this.inScope(() => {
        const name = this.bracketed(() => {
          const names = [this.word()];
          while (this.token.kind === 'id') names.push(this.word());
          if (names.length > 2) this.fail('this "catch" is not supported');
          return this.declare(names[names.length - 1], value(names[names.length - 1], 'error')).name;
        });
        return ` catch (${name}) ${this.body()}`;
      });
      if (this.isWord('catch')) this.fail('more than one "catch" is not supported');
    }
    if (this.isWord('finally')) {
      this.at += 1;
      code += ` finally ${this.body()}`;
    }
    return [code];
  }

  /** log.info and println: left out, rather than stopping the conversion, when they cannot be converted. */
  logLine(token: Token): string[] {
    const start = this.at;
    const helpers = new Set(this.helpers);
    try {
      let method = 'log';
      this.at += 1;
      if (token.value === 'log') {
        this.expect('.');
        method = this.word();
        if (!/^(?:info|warn|error|debug)$/.test(method)) this.fail(`log.${method} is not supported`);
      }
      const args = this.is('(') ? this.args() : [this.expression()];
      if (args.length > 1) this.fail('log messages with several values are not supported');
      this.endStatement();
      return [`console.${method}(${args.map((item) => this.real(item).code).join('')});`];
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      this.helpers.clear();
      for (const helper of helpers) this.helpers.add(helper);
      this.at = start;
      this.nesting = 0;
      let depth = 0;
      do {
        const { kind, value: text } = this.token;
        if (kind === 'end') break;
        if (kind === 'op' && '([{'.includes(text)) depth += 1;
        else if (kind === 'op' && ')]}'.includes(text)) {
          if (depth === 0) break;
          depth -= 1;
        }
        this.at += 1;
      } while (depth > 0 || (!this.token.newLine && !this.is(';')));
      this.take(';');
      return [`// A log message was left out here: ${error.message.replace(/\s+/g, ' ')}.`];
    }
  }

  /** ++, = and += after a target; the value itself when there is none. */
  assignment(target: Value): string {
    const operator = this.token.value;
    const local = [...this.scopes].reverse().flatMap((scope) => [...scope.values()]).find((item) => item.name === target.code);
    const writable = local || /[\w\])]\.\w+$|\]$/.test(target.code);
    if (this.is('++') || this.is('--')) {
      this.at += 1;
      if (!writable || !numeric(target.type)) this.fail(`"${operator}" is not supported here`);
      return `${target.code}${operator}`;
    }
    if (this.is('=') || (/^[-+*/%]=$/.test(operator) && this.is(operator))) {
      this.at += 1;
      if (!writable) this.fail('this assignment is not supported');
      const right = this.real(this.expression());
      let next = operator === '=' ? right : this.arithmetic(target, operator[0], right);
      const plainText = operator === '+=' && (target.type === 'string' || target.type === 'builder');
      if (local) {
        next = this.coerce(next, local.declared);
        const before = local.value.type;
        if (before !== next.type && !(before === 'builder' && operator === '+=')) {
          if (numeric(before) && next.type === 'number') local.value = { ...local.value, type: 'number' };
          else if (next.type !== 'null' && !(before === 'number' && next.type === 'int')) {
            if (before !== 'unknown' && next.type !== 'unknown') this.fail(`"${local.name}" changes from a ${before} to a ${next.type}`);
            local.value = { ...local.value, type: local.declared ?? 'unknown' };
          }
        }
        if (operator === '=' && next.type === 'list') local.value = { ...local.value, item: next.item === local.value.item ? next.item : 'unknown' };
      }
      return plainText ? `${target.code} += ${this.textPart(right).code}` : `${target.code} = ${next.code}`;
    }
    return target.code;
  }

  expressionStatement(result: boolean): string[] {
    const token = this.token;
    const next = this.tokens[this.at + 1];
    // A variable that is not declared (x = 5) belongs to the script.
    if (token.kind === 'id' && next.value === '=' && next.kind === 'op' && !this.local(token.value) && !KEYWORDS.has(token.value)) {
      if (this.scopes.length > 1) this.fail(`"${token.value}" is set before it is declared`);
      const lines = this.declaration(null);
      this.endStatement();
      return lines;
    }
    const builder = this.appended();
    if (builder) return builder;
    if (this.is('++', true) || this.is('--', true)) {
      this.at += 1;
      const target = this.postfix(this.primary());
      if (!numeric(target.type)) this.fail(`"${token.value}" is not supported here`);
      this.endStatement();
      return [`${target.code}${token.value};`];
    }
    const target = this.expression();
    if (this.is('<<')) {
      this.at += 1;
      if (target.type !== 'list') this.fail(`"<<" on a ${target.type} is not supported`);
      const item = this.real(this.expression());
      this.widen(target, item);
      this.endStatement();
      return [`${target.code}.push(${item.code});`];
    }
    const code = this.assignment(target);
    this.endStatement();
    if (!code) return [];
    const ends = result && this.is('}', true) && code === target.code && target.type !== 'void';
    if (ends) return [`return ${this.result(target).code};`];
    if (code === target.code && PHANTOMS.has(target.type)) this.real(target);
    return [`${/^(?:\{|function\b)/.test(code) ? `(${code})` : code};`];
  }

  /** A list that is given an item of another type no longer has one item type. */
  widen(list: Value, item: Value) {
    for (const scope of this.scopes) for (const local of scope.values()) if (local.name === list.code && local.value.item !== item.type) local.value = { ...local.value, item: 'unknown' };
  }

  /** text.append(a).append(b) on a StringBuilder. */
  appended(): string[] | null {
    const local = this.token.kind === 'id' ? this.local(this.token.value) : null;
    if (local?.value.type !== 'builder' || this.tokens[this.at + 1].value !== '.' || this.tokens[this.at + 2].value !== 'append') return null;
    this.at += 1;
    const lines: string[] = [];
    while (this.token.value === '.' && this.token.kind === 'op') {
      this.at += 1;
      if (this.word() !== 'append') this.fail('only append is supported on a StringBuilder here');
      const [item, extra] = this.args();
      if (!item || extra) this.fail('this append is not supported');
      lines.push(`${local.name} += ${this.textPart(item).code};`);
    }
    this.endStatement();
    return lines;
  }

  script(): string {
    const lines: string[] = [];
    while (this.token.kind !== 'end') lines.push(...this.statement());
    lines.push(...this.token.comments);
    return lines.join('\n');
  }
}

const indent = (lines: string[]) =>
  lines
    .join('\n')
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n');

// ---------------------------------------------------------------------------
// Scripts
// ---------------------------------------------------------------------------

/** JavaScript scripts of JMeter: only its vars and log are missing in the app. */
function convertJavaScript(source: string, helpers: Set<string>): string {
  const other = /\b(?:Packages|JavaImporter|importClass|importPackage|props|ctx|prev|sampler|SampleResult|OUT|Parameters|args)\b|\b(?:java|javax|org)\.|\bJava\.type|\bvars\.(?!get\(|put\()\w+|\blog\.(?!info\(|warn\(|error\(|debug\()\w+/.exec(source);
  if (other) throw new Unsupported(`"${other[0]}" is not available in the app`, source.slice(0, other.index).split('\n').length);
  const code = source.replace(/(["'])\$\{([\w.-]+)\}\1/g, (_, _mark: string, name: string) => {
    if (name.startsWith('__')) return `"\${${name}}"`;
    helpers.add('getVar');
    return `getVar(${quote(name)})`;
  });
  const left = code.indexOf('${');
  if (left !== -1) throw new Unsupported('this use of a JMeter ${variable} is not supported', code.slice(0, left).split('\n').length);
  return code
    .replace(/\bvars\.get\(/g, () => {
      helpers.add('getVar');
      return 'getVar(';
    })
    .replace(/\bvars\.put\(/g, () => {
      helpers.add('setVar');
      return 'setVar(';
    })
    .replace(/\blog\.(info|warn|error|debug)\(/g, 'console.$1(')
    .trim();
}

/** Converts one script; what cannot be converted is kept as comments, with the reason. */
export function convertScript(source: JMeterScriptSource): ConvertedScript {
  const helpers = new Set<string>();
  const language = source.language.trim().toLowerCase() || 'groovy';
  let problem: string;
  try {
    if (source.file) throw new Unsupported(`it runs the file ${source.file}, which is not part of the test plan`, 0);
    if (/^(?:javascript|ecmascript|js|nashorn|rhino|graal\.js)$/.test(language)) return { code: convertJavaScript(source.script, helpers), helpers, problem: null };
    if (!/^(?:groovy|beanshell|bsh|java)$/.test(language)) throw new Unsupported(`the language "${source.language}" is not supported`, 0);
    const converter = new ScriptConverter(source.script.replace(/\r\n?/g, '\n'), language === 'groovy');
    return { code: converter.script(), helpers: converter.helpers, problem: null };
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    problem = error.line ? `line ${error.line}: ${error.message}` : error.message;
  }
  const original = source.script.trim() ? ['The original:', '', ...source.script.trimEnd().split(/\r\n|[\n\r\u2028\u2029]/)] : [];
  const comment = [`NOT CONVERTED, does nothing yet: ${problem.replace(/\s+/g, ' ')}.`, 'Write it in JavaScript here: tdp.variables.get("name"), tdp.environment.set("name", value), tdp.request.', ...original];
  return { code: comment.map((line) => `// ${line}`.trimEnd()).join('\n'), helpers: new Set(), problem };
}

/** The scripts of one level (collection, folder or request) as one, in the order they run. */
export function joinScripts(scripts: Array<{ name: string; converted: ConvertedScript }>): string {
  if (!scripts.length) return '';
  const helpers = new Set(scripts.flatMap(({ converted }) => [...converted.helpers]));
  const blocks = scripts.map(({ name, converted }) => {
    const title = `// JMeter: ${name.replace(/\s+/g, ' ')}`;
    // Each has its own variables, and "return" ends only that one.
    return converted.problem !== null || scripts.length === 1 ? `${title}\n${converted.code}` : `${title}\nawait (async () => {\n${indentCode(converted.code)}\n})();`;
  });
  return [helperCode(helpers), ...blocks].filter(Boolean).join('\n\n');
}

/** Code indented by two spaces, unless a text in it spans lines. */
const indentCode = (code: string) => (code.includes('`') ? code : indent([code]));
