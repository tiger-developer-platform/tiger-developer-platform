import type { AiChatAttachment, AiChatImage } from '@tiger-developer-platform/contracts';

import { readTextFile } from '../../../core/lib/textFile.ts';

/** Files and screenshots as attachments. */

export const MAX_ATTACHMENTS = 20;

const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** Longest text sent of a file, in characters. */
const TEXT_LIMIT = 150_000;
/** Larger images are made smaller: providers do that anyway, and every pixel costs tokens. */
const MAX_SIDE = 2000;
const MAX_IMAGE_BYTES = 3_500_000;

const IMAGE_TYPES: string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] satisfies Array<AiChatImage['mime']>;

/** The start and the end of a long text: a log has its last error at the end, a CSV its columns at the start. */
export function shortened(text: string, limit = TEXT_LIMIT): string {
  if (text.length <= limit) return text;
  const start = text.slice(0, Math.floor(limit / 3));
  const end = text.slice(text.length - (limit - start.length));
  return `${start}\n\n(… ${(text.length - limit).toLocaleString('en-US')} characters are left out here …)\n\n${end}`;
}

/** Control characters that text does not have, colored logs included. */
// eslint-disable-next-line no-control-regex
export const isBinary = (text: string) => /[\0-\x06\x0e-\x1a]/.test(text.slice(0, 8000));

const base64Of = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.readAsDataURL(blob);
  });

async function imageOf(file: File): Promise<AiChatImage> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(`${file.name || 'The image'} could not be read. PNG, JPEG, WebP and GIF images can be attached.`);
  });
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= MAX_IMAGE_BYTES && IMAGE_TYPES.includes(file.type)) return { mime: file.type as AiChatImage['mime'], data: await base64Of(file) };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d')!;
    // JPEG has no transparency.
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const draw = (type: AiChatImage['mime']) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9));
    // PNG keeps the text of screenshots sharp.
    const png = await draw('image/png');
    const blob = png && png.size <= MAX_IMAGE_BYTES ? png : await draw('image/jpeg');
    if (!blob) throw new Error('The image could not be read.');
    return { mime: blob === png ? 'image/png' : 'image/jpeg', data: await base64Of(blob) };
  } finally {
    bitmap.close();
  }
}

export async function fileAttachment(file: File): Promise<AiChatAttachment> {
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} is larger than 50 MB.`);
  if (file.type.startsWith('image/') && file.type !== 'image/svg+xml') return { kind: 'image', title: file.name || 'Image', text: '', image: await imageOf(file) };
  const { text } = await readTextFile(file).catch(() => {
    throw new Error(`${file.name} is not a text file or an image.`);
  });
  if (isBinary(text)) throw new Error(`${file.name} is not a text file or an image.`);
  if (!text.trim()) throw new Error(`${file.name} is empty.`);
  return { kind: 'file', title: file.name, text: shortened(text) };
}

/** Opens a file picker; empty when it is cancelled. */
export const pickFiles = () =>
  new Promise<File[]>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.addEventListener('change', () => resolve([...(input.files ?? [])]), { once: true });
    input.addEventListener('cancel', () => resolve([]), { once: true });
    input.click();
  });
