import type { RunTarget } from '@tiger-developer-platform/contracts';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { listFiles } from '../../projects/file-list';

/** Read at the same time. */
const PARALLEL = 32;
const MAIN = /^(?:(?:public|static|final|synchronized|strictfp|protected)\s+)*void\s+main\s*\(\s*(?:(?:final\s+)?(?:java\.lang\.)?String\s*(?:\[\s*\]\s*\w+|\.\.\.\s*\w+|\s\w+\s*\[\s*\]))?\s*\)/;

/** Blanks comments and texts, so that positions and lines stay. */
const blank = (source: string) => source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'/g, (text) => text.replace(/[^\n]/g, ' '));

/** The classes with a main method, by the names Java knows them by. */
export function mainClasses(source: string, file: string): RunTarget[] {
  if (!/\bvoid\s+main\s*\(/.test(source)) return [];
  const text = blank(source);
  const inPackage = /^\s*(?:@[\w.]+\s*)*package\s+([\w.]+)\s*;/m.exec(text)?.[1];
  const found: RunTarget[] = [];
  /** For each open brace the class it belongs to, or null for other blocks. */
  const open: Array<string | null> = [];
  let named: string | null = null;
  let line = 1;
  let word = false;
  for (let index = 0; index < text.length; index++) {
    const letter = text[index];
    if (letter === '\n') line++;
    if (/[\w$]/.test(letter)) {
      if (!word) {
        const rest = text.slice(index, index + 400);
        const type = /^(?:class|interface|enum|record)\s+([\p{L}\p{N}_$]+)/u.exec(rest);
        if (type && text[index - 1] !== '.') named = type[1];
        // Only members of a class that can be reached by its name, or of a file without one (Java 25).
        const classes = open.filter((name) => name !== null);
        if (classes.length === open.length && named === null && MAIN.test(rest) && !/\bprivate\s+(?:(?:static|final)\s+)*$/.test(text.slice(Math.max(0, index - 60), index))) {
          const names = classes.length ? classes.join('$') : path.posix.basename(file, '.java');
          const value = inPackage ? `${inPackage}.${names}` : names;
          const at = line + rest.slice(0, rest.search(/\bmain\b/)).split('\n').length - 1;
          if (!found.some((other) => other.value === value)) found.push({ value, path: file, line: at });
        }
      }
      word = true;
      continue;
    }
    word = false;
    if (letter === '{') {
      open.push(named);
      named = null;
    } else if (letter === '}') open.pop();
    else if (letter === ';') named = null;
  }
  return found;
}

export async function findMainClasses(root: string, files?: string[]): Promise<RunTarget[]> {
  const list = files ?? (await listFiles(root)).files.filter((file) => file.endsWith('.java'));
  const found: RunTarget[][] = [];
  for (let start = 0; start < list.length; start += PARALLEL) {
    found.push(...(await Promise.all(list.slice(start, start + PARALLEL).map(async (file) => mainClasses(await fs.readFile(path.join(root, file), 'utf8').catch(() => ''), file)))));
  }
  return found.flat().sort((a, b) => a.value.localeCompare(b.value));
}

/** The file of a class; null when it is not in the project, such as one of a library. */
export async function fileOfClass(root: string, name: string): Promise<string | null> {
  const files = (await listFiles(root)).files.filter((file) => file.endsWith('.java'));
  const end = `${name.replace(/\$.*/, '').replaceAll('.', '/')}.java`;
  const likely = files.filter((file) => file === end || file.endsWith(`/${end}`));
  for (const list of [likely, files]) {
    const target = (await findMainClasses(root, list)).find(({ value }) => value === name);
    if (target) return target.path;
  }
  return null;
}
