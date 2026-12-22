import { BadRequestException } from '@nestjs/common';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { NoteColor } from '@tiger-developer-platform/contracts';

import { ASSET_BYTES_MAX, ASSET_TYPES, NAME_MAX, NOTE_COLORS, TITLE_MAX } from './dto/notes.dto';

/**
 * The app's own notes file (.tdpnotes): gzipped JSON with the pages as the
 * editor stores them and their images, so nothing is lost on the way.
 */
export const FILE_FORMAT = 'tiger-developer-platform.notes';
export const FILE_VERSION = 1;
/** Of the JSON and so of the file: one string in memory, below what V8 allows. */
export const MAX_FILE_BYTES = 400 * 1024 * 1024;

export interface FilePage {
  title: string;
  /** Index of the page it is under, earlier in the same list. */
  parent: number | null;
  favorite: boolean;
  createdAt: string;
  updatedAt: string;
  content: Record<string, unknown>;
}

export interface FileSection {
  name: string;
  color: NoteColor;
  pages: FilePage[];
}

export interface FileNotebook {
  name: string;
  color: NoteColor;
  sections: FileSection[];
}

/** One of the lists has items: whole notebooks, a section, or a page with its subpages. */
export interface NotesFile {
  notebooks: FileNotebook[];
  sections: FileSection[];
  pages: FilePage[];
  /** Images by the id the pages name them with; `data` is base64. */
  assets: Record<string, { mime: string; data: string }>;
}

const compress = promisify(gzip);
const decompress = promisify(gunzip);

export async function encodeNotesFile(file: NotesFile): Promise<Buffer> {
  const size = Object.values(file.assets).reduce((sum, asset) => sum + asset.data.length, 0);
  let json = '';
  if (size <= MAX_FILE_BYTES) json = JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, exportedAt: new Date().toISOString(), ...file });
  if (!json || Buffer.byteLength(json) > MAX_FILE_BYTES) {
    throw new BadRequestException('These notes are too large for one file. Export the notebooks or sections one by one.');
  }
  return compress(json);
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const damaged = () => new BadRequestException('The notes file is damaged.');

function list<T>(value: unknown, read: (item: Json, index: number) => T): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw damaged();
  return value.map((item, index) => {
    if (!isObject(item)) throw damaged();
    return read(item, index);
  });
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const color = (value: unknown): NoteColor => NOTE_COLORS.find((item) => item === value) ?? 'gray';
const time = (value: unknown): string => {
  const date = new Date(typeof value === 'string' ? value : NaN);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
};

function readPage(item: Json, index: number): FilePage {
  const { content } = item;
  const parent = item.parent ?? null;
  if (!isObject(content) || content.type !== 'doc') throw damaged();
  if (parent !== null && !(Number.isInteger(parent) && (parent as number) >= 0 && (parent as number) < index)) throw damaged();
  return {
    title: text(item.title, TITLE_MAX),
    parent: parent as number | null,
    favorite: item.favorite === true,
    createdAt: time(item.createdAt),
    updatedAt: time(item.updatedAt),
    content,
  };
}

const readSection = (item: Json): FileSection => ({
  name: text(item.name, NAME_MAX) || 'Untitled section',
  color: color(item.color),
  pages: list(item.pages, readPage),
});

/** Images the app can show; others are left out. */
function readAssets(value: unknown): NotesFile['assets'] {
  if (value === undefined) return {};
  if (!isObject(value)) throw damaged();
  const usable = ([, asset]: [string, unknown]) =>
    isObject(asset) &&
    ASSET_TYPES.includes(asset.mime as string) &&
    typeof asset.data === 'string' &&
    asset.data.length > 0 &&
    asset.data.length <= Math.ceil(ASSET_BYTES_MAX / 3) * 4;
  return Object.fromEntries(Object.entries(value).filter(usable)) as NotesFile['assets'];
}

/** Reads a notes file; it may come from someone else, so everything in it is checked. */
export async function decodeNotesFile(data: Buffer): Promise<NotesFile> {
  let file: unknown;
  try {
    file = JSON.parse((await decompress(data, { maxOutputLength: MAX_FILE_BYTES })).toString('utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw new BadRequestException('The notes file is too large.');
    throw new BadRequestException('This is not a notes file of Tiger Developer Platform, or it is damaged.');
  }
  if (!isObject(file) || file.format !== FILE_FORMAT) throw new BadRequestException('This is not a notes file of Tiger Developer Platform.');
  if (typeof file.version !== 'number') throw damaged();
  if (file.version > FILE_VERSION) throw new BadRequestException('The notes file was made with a newer version of the app. Update the app to import it.');
  return {
    notebooks: list(file.notebooks, (item) => ({
      name: text(item.name, NAME_MAX) || 'Untitled notebook',
      color: color(item.color),
      sections: list(item.sections, readSection),
    })),
    sections: list(file.sections, readSection),
    pages: list(file.pages, readPage),
    assets: readAssets(file.assets),
  };
}
