import type { DatabaseType } from '@tiger-developer-platform/contracts';

import { splitStatements } from './sqlStatements.ts';

/** Statements with fewer words in common are different statements, not versions of one. */
const SAME = 0.3;

const wordsOf = (sql: string) => new Set(sql.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ?? []);

/** What a statement does: its first word, or the method of a MongoDB command. */
function verbOf(statement: string, mongo: boolean): string {
  if (mongo) return /\.(\w+)\s*\(/.exec(statement)?.[1] ?? '';
  const word = /[a-z]+/i.exec(statement)?.[0].toLowerCase() ?? '';
  // A SELECT is often rewritten with a CTE.
  return word === 'with' ? 'select' : word;
}

/** 0 for different statements, 1 for the same words. */
function similarity(a: string, b: string, mongo: boolean): number {
  if (verbOf(a, mongo) !== verbOf(b, mongo)) return 0;
  const [left, right] = [wordsOf(a), wordsOf(b)];
  const shared = [...left].filter((word) => right.has(word)).length;
  return (2 * shared) / Math.max(1, left.size + right.size);
}

/**
 * Puts SQL of an answer into a script: a new version of a statement replaces
 * it, and other statements are added after the one before them. The user
 * reviews the result, so a wrong guess is seen.
 */
export function withSuggestion(script: string, suggestion: string, type: DatabaseType | null | undefined): string {
  const mongo = type === 'mongodb';
  const current = splitStatements(script, type);
  const suggested = splitStatements(suggestion, type);
  if (!current.length || !suggested.length) return suggested.length ? suggestion.trim() : script;

  let result = '';
  /** End of the part of the script that is in the result. */
  let done = 0;
  let next = 0;
  let read = 0;
  const waiting: string[] = [];

  for (const { from, to } of suggested) {
    const statement = suggestion.slice(from, to);
    // The comments before it belong to it, unless the script has them already.
    const comments = suggestion.slice(read, from).trim();
    const text = comments && !script.includes(comments) ? `${comments}\n${statement}` : statement;
    read = to;

    let best = -1;
    let score = SAME;
    for (let index = next; index < current.length; index += 1) {
      const found = similarity(script.slice(current[index].from, current[index].to), statement, mongo);
      if (found >= score && (best === -1 || found > score)) [best, score] = [index, found];
    }
    if (best === -1) {
      waiting.push(text);
      continue;
    }
    const target = current[best];
    const ended = /;\s*$/.test(script.slice(target.from, target.to));
    const version = mongo ? text : ended ? text.replace(/;?\s*$/, ';') : text.replace(/;\s*$/, '');
    result += `${script.slice(done, target.from)}${waiting.splice(0).map((item) => `${endStatement(item, mongo)}\n\n`).join('')}${version}`;
    done = target.to;
    next = best + 1;
  }
  if (!waiting.length) return result + script.slice(done);
  // After the last statement that was changed, or at the end.
  const at = next > 0 ? done : current[current.length - 1].to;
  const before = result + script.slice(done, at);
  return `${endStatement(before, mongo)}\n\n${waiting.map((item, index) => (index < waiting.length - 1 ? endStatement(item, mongo) : item)).join('\n\n')}${script.slice(at)}`;
}

const endStatement = (sql: string, mongo: boolean) => (mongo || /;\s*$/.test(sql) ? sql : `${sql};`);
