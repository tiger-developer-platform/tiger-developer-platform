import type { MessagingData } from '@tiger-developer-platform/contracts';

/**
 * JSON with line breaks and indents; null if the text is not JSON. Only the white
 * space changes: parsing and writing it again would round long numbers.
 */
export function formatJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g) ?? [];
  let out = '';
  let depth = 0;
  const line = () => `\n${'  '.repeat(depth)}`;
  tokens.forEach((token, index) => {
    const before = tokens[index - 1];
    if (token === '}' || token === ']') {
      depth -= 1;
      out += before === '{' || before === '[' ? token : line() + token;
      return;
    }
    if (before === '{' || before === '[' || before === ',') out += line();
    out += token === ':' ? ': ' : token;
    if (token === '{' || token === '[') depth += 1;
  });
  return out;
}

/** XML with one element per line; null if the text is not XML. Elements that have text stay on one line. */
export function formatXml(text: string): string | null {
  const source = text.trim();
  if (!/^<[?!a-z_]/i.test(source) || !source.endsWith('>')) return null;
  const parts = source.match(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g) ?? [];
  const isTag = (part: string | undefined) => part !== undefined && /^<[^!?]/.test(part);
  const opens = (part: string | undefined) => isTag(part) && !part!.startsWith('</') && !part!.endsWith('/>');
  let out = '';
  let depth = 0;
  let inline = false;
  for (const [index, part] of parts.entries()) {
    const closes = part.startsWith('</');
    if (closes) depth -= 1;
    if (depth < 0) return null;
    if (!part.startsWith('<') || part.startsWith('<![CDATA[')) {
      if (!part.trim()) continue;
      out += part;
      inline = true;
      continue;
    }
    const empty = closes && opens(parts[index - 1]);
    out += inline || empty || !out ? part : `\n${'  '.repeat(depth)}${part}`;
    inline = inline && !closes;
    if (opens(part)) depth += 1;
  }
  return depth === 0 ? out : null;
}

/** Bytes as hex with their readable characters, 16 in a line. */
export function hexDump(base64: string, limit = 16 * 1024): string {
  const bytes = atob(base64);
  const lines: string[] = [];
  for (let at = 0; at < Math.min(bytes.length, limit); at += 16) {
    const row = bytes.slice(at, Math.min(at + 16, limit));
    const hex = Array.from(row, (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');
    lines.push(`${at.toString(16).padStart(6, '0')}  ${hex.padEnd(47)}  ${row.replace(/[^\x20-\x7e]/g, '.')}`);
  }
  if (bytes.length > limit) lines.push(`… ${(bytes.length - limit).toLocaleString('en-US')} more bytes`);
  return lines.join('\n');
}

export type ViewFormat = 'json' | 'xml' | 'text' | 'hex';

/** How a value is best read, and its text in that form. */
export function readableValue(data: MessagingData): { format: ViewFormat; text: string } {
  if (data.encoding === 'base64') return { format: 'hex', text: hexDump(data.data) };
  const start = data.data.trimStart()[0];
  // A number or a word is JSON too, but nothing to format.
  const json = start === '{' || start === '[' ? formatJson(data.data) : null;
  if (json !== null) return { format: 'json', text: json };
  const xml = start === '<' ? formatXml(data.data) : null;
  return xml !== null ? { format: 'xml', text: xml } : { format: 'text', text: data.data };
}

/** One line for a table cell. */
export function previewOf(data: MessagingData | null, length = 300): string {
  if (!data) return '';
  if (data.encoding === 'text') return data.data.slice(0, length).replace(/\s+/g, ' ');
  return Array.from(atob(data.data.slice(0, 64)), (char) => char.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');
}

export const countText = (value: number | null | undefined) => (value === null || value === undefined ? '–' : value.toLocaleString('en-US'));

/** 30,412 → 30.4k, for narrow places. */
export function shortCount(value: number): string {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']] as const) {
    if (value >= size) return `${(Math.floor((value / size) * 10) / 10).toString()}${unit}`;
  }
  return String(value);
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const power = Math.min(3, Math.floor(Math.log2(bytes) / 10));
  return `${(bytes / 1024 ** power).toFixed(1)} ${['KB', 'MB', 'GB'][power - 1]}`;
}

export function timeText(at: number | null): string {
  if (at === null || at < 0) return '–';
  const date = new Date(at);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

/** Settings in milliseconds and bytes, such as "604800000" → "7 days"; null when there is nothing to say. */
export function propertyHint(name: string, value: string): string | null {
  const number = Number(value);
  if (!/^-?\d+$/.test(value)) return null;
  if (number === -1 && /\.(ms|bytes)$/.test(name)) return 'no limit';
  if (name.endsWith('.ms')) {
    for (const [size, unit] of [[86_400_000, 'day'], [3_600_000, 'hour'], [60_000, 'minute'], [1000, 'second']] as const) {
      if (number >= size) return `${Number((number / size).toFixed(1))} ${unit}${number === size ? '' : 's'}`;
    }
  }
  return name.endsWith('.bytes') && number >= 1024 ? sizeText(number) : null;
}
