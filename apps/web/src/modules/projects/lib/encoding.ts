import { decodeText, type DecodedText } from '../../../core/lib/textFile.ts';

export type Encoding = DecodedText['encoding'];
export type LineEnding = 'LF' | 'CRLF';

export const ENCODINGS: Encoding[] = ['UTF-8', 'UTF-8 (BOM)', 'UTF-16 LE', 'UTF-16 BE', 'Windows-1254'];

export interface FileText {
  /** With "\n" at the end of each line. */
  text: string;
  encoding: Encoding;
  lineEnding: LineEnding;
}

export function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(binary);
}

/** Null when it is not text. */
export function readFile(bytes: Uint8Array): FileText | null {
  const { text, encoding } = decodeText(bytes);
  if (!encoding.startsWith('UTF-16') && bytes.subarray(0, 8000).includes(0)) return null;
  const crlf = text.split('\r\n').length - 1;
  const all = text.split('\n').length - 1;
  return { text: text.replace(/\r\n?/g, '\n'), encoding, lineEnding: crlf > all / 2 ? 'CRLF' : 'LF' };
}

/** The bytes of Windows-1254, by what the browser reads them as. */
let codePage: Map<string, number> | null = null;
function toWindows1254(text: string): Uint8Array {
  codePage ??= new Map([...new TextDecoder('windows-1254').decode(Uint8Array.from({ length: 256 }, (_, byte) => byte))].map((char, byte) => [char, byte]));
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    const byte = codePage.get(text[index]);
    if (byte === undefined) throw new Error(`"${String.fromCodePoint(text.codePointAt(index)!)}" cannot be saved as Windows-1254. Choose UTF-8 at the bottom right of the editor, then save again.`);
    bytes[index] = byte;
  }
  return bytes;
}

function toUtf16(text: string, littleEndian: boolean): Uint8Array {
  const view = new DataView(new ArrayBuffer(text.length * 2 + 2));
  view.setUint16(0, 0xfeff, littleEndian);
  for (let index = 0; index < text.length; index++) view.setUint16(index * 2 + 2, text.charCodeAt(index), littleEndian);
  return new Uint8Array(view.buffer);
}

export function writeFile({ text, encoding, lineEnding }: FileText): Uint8Array {
  const content = lineEnding === 'CRLF' ? text.replaceAll('\n', '\r\n') : text;
  switch (encoding) {
    case 'UTF-8':
      return new TextEncoder().encode(content);
    case 'UTF-8 (BOM)':
      return new TextEncoder().encode(`\ufeff${content}`);
    case 'UTF-16 LE':
    case 'UTF-16 BE':
      return toUtf16(content, encoding === 'UTF-16 LE');
    case 'Windows-1254':
      return toWindows1254(content);
  }
}

/** The indentation most lines use; null when there is none to go by. */
export function findIndent(text: string): string | null {
  const counts = new Map<string, number>();
  let before = 0;
  for (const line of text.slice(0, 200_000).split('\n').slice(0, 2000)) {
    if (!line.trim()) continue;
    if (line.startsWith('\t')) {
      counts.set('\t', (counts.get('\t') ?? 0) + 1);
      continue;
    }
    const spaces = line.length - line.trimStart().length;
    const step = spaces - before;
    before = spaces;
    // A single space is mostly the star of a comment.
    if (step >= 2 && step <= 8) counts.set(' '.repeat(step), (counts.get(' '.repeat(step)) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
