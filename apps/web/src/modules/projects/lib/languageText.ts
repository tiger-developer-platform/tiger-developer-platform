import type { Text } from '@codemirror/state';

/** What the Language Server Protocol says, in terms of the editor; without the editor itself, for the tests. */

export interface Position {
  line: number;
  character: number;
}
export interface Range {
  start: Position;
  end: Position;
}
export interface TextEdit {
  range: Range;
  newText: string;
}
export interface Place {
  uri: string;
  range: Range;
}

/** Address of a file of a project, whose own address the service gives. */
export const uriOf = (rootUri: string, path: string) => `${rootUri}/${path.split('/').map(encodeURIComponent).join('/')}`;

const plain = (uri: string) => {
  let text = uri;
  try {
    text = decodeURIComponent(uri);
  } catch {
    // A "%" that is no escape.
  }
  return text.replace(/^file:\/\/\/([a-z]):/i, (_, drive: string) => `file:///${drive.toLowerCase()}:`);
};

/** The path in the project; null for a file outside of it. Servers write addresses in their own way. */
export function pathOf(rootUri: string, uri: string): string | null {
  const root = `${plain(rootUri)}/`;
  const file = plain(uri);
  return file.startsWith(root) ? file.slice(root.length) : null;
}

/** Never outside of the text, as the server may know another one. */
export function offsetOf(doc: Text, { line, character }: Position): number {
  if (line >= doc.lines) return doc.length;
  const { from, to } = doc.line(Math.max(0, line) + 1);
  return Math.min(from + Math.max(0, character), to);
}

export function positionOf(doc: Text, offset: number): Position {
  const line = doc.lineAt(offset);
  return { line: line.number - 1, character: offset - line.from };
}

/** The places an answer names, which has several forms. */
export function placesOf(answer: unknown): Place[] {
  const list = (answer ? [answer].flat() : []) as Array<Partial<Place> & { targetUri?: string; targetSelectionRange?: Range }>;
  return list.flatMap(({ uri, range, targetUri, targetSelectionRange }) => {
    const place = { uri: uri ?? targetUri, range: range ?? targetSelectionRange };
    return place.uri && place.range ? [place as Place] : [];
  });
}

/** Snippets of the protocol as those of CodeMirror: no escapes but for braces, and the last stop has number 0 there. */
export function toSnippet(text: string): string {
  let result = '';
  for (let i = 0; i < text.length; i++) {
    const rest = text.slice(i);
    const stop = /^\$(?:(\d+)|\{(\d+)(?:\}|\|((?:\\.|[^|\\])*)\|\}|:))/.exec(rest);
    if (/^\\[$}\\,|]/.test(rest)) {
      // A brace would begin a field after "$" or "#".
      result += text[++i] === '$' && text[i + 1] === '{' ? '$\\' : text[i];
    } else if (stop) {
      const number = stop[1] ?? stop[2];
      const order = number === '0' ? '9999' : number;
      if (stop[3] !== undefined) result += `\${${order}:${stop[3].split(/(?<!\\),/)[0].replaceAll('\\', '')}}`;
      else if (stop[0].endsWith(':')) {
        const end = text.indexOf('}', i);
        result += `\${${order}:${text.slice(i + stop[0].length, end < 0 ? undefined : end).replaceAll('\\', '')}}`;
        if (end < 0) break;
        i = end;
        continue;
      } else result += `\${${order}}`;
      i += stop[0].length - 1;
    } else result += text[i];
  }
  return result;
}

export interface ServerCompletion {
  label: string;
  labelDetails?: { detail?: string; description?: string };
  kind?: number;
  detail?: string;
  documentation?: string | { kind: 'plaintext' | 'markdown'; value: string };
  sortText?: string;
  filterText?: string;
  insertText?: string;
  insertTextFormat?: number;
  textEdit?: { newText: string; range?: Range; insert?: Range };
  textEditText?: string;
  additionalTextEdits?: TextEdit[];
  data?: unknown;
}

export interface CompletionAnswer {
  isIncomplete?: boolean;
  items: ServerCompletion[];
  itemDefaults?: { editRange?: Range | { insert: Range }; insertTextFormat?: number; data?: unknown };
}

const KINDS = ['', 'text', 'method', 'function', 'class', 'property', 'variable', 'class', 'interface', 'namespace', 'property', 'keyword', 'constant', 'enum', 'keyword', 'text', 'constant', 'text', 'variable', 'text', 'constant', 'constant', 'class', 'method', 'keyword', 'type'];

export interface Suggestion {
  item: ServerCompletion;
  label: string;
  displayLabel?: string;
  detail?: string;
  type: string;
  sortText: string;
  /** What the server would put first comes first among those that match as well. */
  boost: number;
  text: string;
  snippet: boolean;
  /** How far before the word it begins, such as the "." that becomes "?.", and how far after the cursor it ends. */
  before: number;
  after: number;
}

/** The suggestions of an answer, for a word that starts at `from` and ends at the cursor. */
export function suggestionsOf({ items, itemDefaults = {} }: CompletionAnswer, doc: Text, from: number, cursor: number): Suggestion[] {
  const orders = new Map([...new Set(items.map(({ sortText, label }) => sortText ?? label))].sort().map((text, index, all) => [text, index / Math.max(1, all.length)]));
  const common = itemDefaults.editRange && ('insert' in itemDefaults.editRange ? itemDefaults.editRange.insert : itemDefaults.editRange);
  return items.map((raw) => {
    const item = { ...raw, data: raw.data ?? itemDefaults.data };
    const range = item.textEdit?.range ?? item.textEdit?.insert ?? common;
    const start = range ? offsetOf(doc, range.start) : from;
    const before = Math.max(0, from - start);
    const sortText = item.sortText ?? item.label;
    // The word is compared with this, so it has to begin where the word does.
    const prefix = doc.sliceString(start, from);
    const filter = item.filterText && !item.filterText.startsWith(item.label) ? item.filterText : item.label;
    const label = before && filter.startsWith(prefix) ? filter.slice(before) : filter;
    const detail = item.labelDetails ? [item.labelDetails.detail, item.labelDetails.description].filter(Boolean).join('  ') : item.detail;
    return {
      item,
      label,
      ...(label !== item.label && { displayLabel: item.label }),
      ...(detail && { detail }),
      type: KINDS[item.kind ?? 0] || 'text',
      sortText,
      boost: -Math.round(orders.get(sortText)! * 50),
      text: item.textEdit?.newText ?? item.textEditText ?? item.insertText ?? item.label,
      snippet: (item.insertTextFormat ?? itemDefaults.insertTextFormat) === 2,
      before,
      after: range ? Math.max(0, offsetOf(doc, range.end) - cursor) : 0,
    };
  });
}

/** The text after edits that all refer to the text before. Null when one of them is not about `name`: the server knew another text. */
export function renameIn(doc: Text, edits: TextEdit[], name: string): Array<{ from: number; to: number; insert: string }> | null {
  const changes = edits.map(({ range, newText }) => ({ from: offsetOf(doc, range.start), to: offsetOf(doc, range.end), insert: newText })).sort((a, b) => a.from - b.from);
  return changes.every(({ from, to }) => doc.sliceString(from, to).includes(name)) ? changes : null;
}
