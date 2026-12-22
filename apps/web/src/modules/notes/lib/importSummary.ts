import type { NotesImportResult } from '@tiger-developer-platform/contracts';

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** "Imported 1 notebook, 2 sections and 5 pages." */
export function importSummary({ notebooks, sections, pages, missingImages }: NotesImportResult): string {
  const parts = [notebooks && counted(notebooks, 'notebook'), sections && counted(sections, 'section'), counted(pages, 'page')].filter(Boolean);
  const last = parts.pop();
  const summary = `Imported ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
  return missingImages ? `${summary}\n\n${counted(missingImages, 'image')} could not be read from the file.` : summary;
}
