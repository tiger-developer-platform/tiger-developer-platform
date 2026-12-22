import type { NoteItemKind } from '@tiger-developer-platform/contracts';

import { downloadBlob } from '../../../core/lib/download';
import { notesApi } from '../api';
import { fileName } from './markdown';
import { flushPages } from './openPages';

/** The app's own file: the notes with their images, to import here or in another installation. */
export const NOTES_FILE = '.tdpnotes';
/** The service's limit. */
const MAX_FILE_BYTES = 400 * 1024 * 1024;

/** Saves everything, or one notebook, section or page (with its subpages), as a file. */
export async function exportNotes(name: string, item?: { kind: NoteItemKind; id: string }): Promise<void> {
  if (!(await flushPages())) throw new Error('A page has changes that could not be saved. Save it first, so the file has them.');
  downloadBlob(`${fileName(name)}${NOTES_FILE}`, await notesApi.exportFile(item));
}

/** Lets the user choose a notes file; never settles when they cancel. */
export const pickNotesFile = () =>
  new Promise<File>((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = NOTES_FILE;
    input.addEventListener('change', () => input.files?.[0] && resolve(input.files[0]), { once: true });
    input.click();
  });

export function checkSize(file: File): void {
  if (file.size > MAX_FILE_BYTES) throw new Error('The notes file is larger than 400 MB.');
}
