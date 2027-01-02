import { fuzzyMatch } from '../../../core/lib/fuzzy.ts';
import { folderOf, nameOf } from './paths.ts';

export interface SearchedFile {
  projectId: string;
  path: string;
}

export interface FoundFile extends SearchedFile {
  score: number;
  /** Matched letters of the name and of the folder. */
  namePositions: number[];
  folderPositions: number[];
}

/** "main.ts:20" also names a line. */
export function parseFileQuery(query: string): { text: string; line: number | null } {
  const [, text, line] = /^(.*?)(?::(\d*))?$/.exec(query.trim()) ?? [];
  return { text: (text ?? '').replace(/\s+/g, '').replaceAll('\\', '/'), line: line ? Number(line) : null };
}

/** Whether the letters are in the text in this order: most files are ruled out by it. */
function hasLetters(letters: string, text: string): boolean {
  let at = -1;
  for (const letter of letters) {
    at = text.indexOf(letter, at + 1);
    if (at === -1) return false;
  }
  return true;
}

const RECENT_BONUS = 60;

/** The best matches, by name before by folder; without a text the recent ones. */
export function searchFiles(files: SearchedFile[], text: string, { recent, projectId, limit = 100 }: { recent: string[]; projectId: string | null; limit?: number }): FoundFile[] {
  const rank = new Map(recent.map((key, index) => [key, index]));
  const rankOf = (file: SearchedFile) => rank.get(`${file.projectId}/${file.path}`);
  if (!text) {
    return files
      .filter((file) => rankOf(file) !== undefined)
      .sort((a, b) => rankOf(a)! - rankOf(b)!)
      .slice(0, limit)
      .map((file) => ({ ...file, score: 0, namePositions: [], folderPositions: [] }));
  }
  const letters = text.toLowerCase();
  const found: FoundFile[] = [];
  for (const file of files) {
    if (!hasLetters(letters, file.path.toLowerCase())) continue;
    const name = nameOf(file.path);
    const start = file.path.length - name.length;
    const inName = text.includes('/') ? null : fuzzyMatch(text, name);
    const match = inName ?? fuzzyMatch(text, file.path);
    if (!match) continue;
    found.push({
      ...file,
      score: match.score + (inName ? 400 : 0) + (rankOf(file) === undefined ? 0 : RECENT_BONUS) + (file.projectId === projectId ? 30 : 0) - file.path.length * 0.05,
      namePositions: inName ? inName.positions : match.positions.filter((position) => position >= start).map((position) => position - start),
      folderPositions: inName ? [] : match.positions.filter((position) => position < folderOf(file.path).length),
    });
  }
  return found.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path)).slice(0, limit);
}
