/** Reading text files, with encoding detection (UTF-8, UTF-16, Turkish Windows-1254). */

export interface DecodedText {
  text: string;
  /** Detected encoding (shown to the user). */
  encoding: 'UTF-8' | 'UTF-8 (BOM)' | 'UTF-16 LE' | 'UTF-16 BE' | 'Windows-1254';
}

/** UTF-16 LE without BOM: the second byte of ASCII characters is zero. */
function looksUtf16le(bytes: Uint8Array): boolean {
  const sample = Math.min(bytes.length, 1024) & ~1;
  if (sample < 4) return false;
  let zeros = 0;
  for (let i = 1; i < sample; i += 2) if (bytes[i] === 0) zeros++;
  return zeros / (sample / 2) > 0.6;
}

export function decodeText(bytes: Uint8Array): DecodedText {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8 (BOM)' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16 LE' };
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16 BE' };
  }
  if (looksUtf16le(bytes)) {
    return { text: new TextDecoder('utf-16le').decode(bytes), encoding: 'UTF-16 LE' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    // Not valid UTF-8: the Turkish code page of older Windows tools.
    return { text: new TextDecoder('windows-1254').decode(bytes), encoding: 'Windows-1254' };
  }
}

/** Throws for a file that is not text. */
export async function readTextFile(file: File): Promise<DecodedText> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.subarray(0, 8000).includes(0) && !looksUtf16le(bytes) && bytes[0] !== 0xff && bytes[0] !== 0xfe) {
    throw new Error(`${file.name} does not look like a text file.`);
  }
  return decodeText(bytes);
}

/** Whether the dragged data is a file. */
export const hasFiles = (event: { dataTransfer: DataTransfer | null }) =>
  Boolean(event.dataTransfer?.types.includes('Files'));
