import { readTextFile, type DecodedText } from '../../../core/lib/textFile.ts';

/** Opening/saving SQL files: file picker and save dialog. */

/** Extensions shown in the file picker. */
export const SQL_FILE_ACCEPT =
  '.sql,.txt,.ddl,.dml,.psql,.pgsql,.mysql,.tsql,.pls,.pks,.pkb,.plsql,.prc,.fnc,.trg,.vw,text/plain,application/sql';

/** Largest file that can be loaded into the editor. */
export const MAX_SQL_FILE_BYTES = 20 * 1024 * 1024;

export interface SqlFile extends DecodedText {
  name: string;
}

export async function readSqlFile(file: File): Promise<SqlFile> {
  if (file.size > MAX_SQL_FILE_BYTES) {
    const mb = (file.size / 1024 / 1024).toFixed(1);
    throw new Error(`${file.name} is ${mb} MB; files up to 20 MB can be opened in the editor.`);
  }
  return { name: file.name, ...(await readTextFile(file)) };
}

/** Opens a file picker; null if cancelled. Must be called within a user gesture. */
export function pickSqlFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = SQL_FILE_ACCEPT;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

/** File name from the tab name: .sql is appended if there is no extension. */
export function sqlFileName(title: string): string {
  const base = title.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'query';
  return /\.[a-z0-9]{1,6}$/i.test(base) ? base : `${base}.sql`;
}

interface SaveFilePicker {
  showSaveFilePicker?: (options: {
    suggestedName: string;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<{ createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }> }>;
}

/**
 * Saves text to a file: the system save dialog if supported, otherwise a
 * download. false if cancelled.
 */
export async function saveSqlFile(name: string, text: string): Promise<boolean> {
  return saveTextFile(name, text, { description: 'SQL file', mime: 'text/plain', extensions: ['.sql', '.txt'] });
}

export interface SaveFileType {
  description: string;
  mime: string;
  extensions: string[];
}

/** Saves text with the system save dialog when supported, otherwise as a download; false if cancelled. */
export async function saveTextFile(name: string, text: string, type: SaveFileType): Promise<boolean> {
  return saveBlobFile(name, new Blob([text], { type: `${type.mime};charset=utf-8` }), type);
}

/** Saves data (such as binary cell values) like saveTextFile. */
export async function saveBlobFile(name: string, blob: Blob, type: SaveFileType): Promise<boolean> {
  const picker = (window as Window & SaveFilePicker).showSaveFilePicker;

  if (picker) {
    try {
      const handle = await picker({
        suggestedName: name,
        types: [{ description: type.description, accept: { [type.mime]: type.extensions } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
      // If the dialog cannot be opened (permission, iframe), fall back to a download.
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

/** Folder of a file path (Windows or POSIX separators). */
export function directoryOf(filePath: string): string {
  const index = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  return index > 0 ? filePath.slice(0, index) : filePath;
}

const LAST_DIRECTORY_KEY = 'tiger.lastScriptDirectory';

/** Folder of the last opened or saved script; the file dialogs start there. */
export function lastScriptDirectory(): string | null {
  try {
    return window.localStorage.getItem(LAST_DIRECTORY_KEY);
  } catch {
    return null;
  }
}

export function rememberScriptDirectory(filePath: string): void {
  try {
    window.localStorage.setItem(LAST_DIRECTORY_KEY, directoryOf(filePath));
  } catch {
    // Ignore.
  }
}
