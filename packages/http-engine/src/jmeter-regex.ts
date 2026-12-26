import { regexOf } from './tests.ts';

/*
 * Extractors of JMeter as the pattern of a value save, which takes the first
 * group of the first match. The template ($2$) and the match number are
 * written into the pattern itself.
 */

export type ExtractorSource = { regex: string; template: string } | { left: string; right: string };

/** The groups of a pattern that capture, by where they open. */
function captures(pattern: string): number[] {
  const found: number[] = [];
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '\\') index += 1;
    else if (inClass) inClass = char !== ']';
    else if (char === '[') inClass = true;
    else if (char === '(' && (pattern[index + 1] !== '?' || /^\(\?<[^=!]/.test(pattern.slice(index, index + 4)))) found.push(index);
  }
  return found;
}

/** The pattern with only its group `keep` capturing (none for 0). */
function onlyGroup(pattern: string, keep: number): string {
  let result = '';
  let from = 0;
  captures(pattern).forEach((at, index) => {
    const named = /^\(\?<[^>]*>/.exec(pattern.slice(at))?.[0] ?? '(';
    result += `${pattern.slice(from, at)}${index + 1 === keep ? '(' : '(?:'}`;
    from = at + named.length;
  });
  return result + pattern.slice(from);
}

const escapeRegex = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
/** {{variables}} are filled in when the pattern is used: they are not escaped. */
const literal = (text: string) =>
  text
    .split(/(\{\{[^{}]+\}\})/)
    .map((part, index) => (index % 2 ? part : escapeRegex(part)))
    .join('');

/** The pattern that saves what the extractor saves, or why there is none. */
export function extractorPattern(source: ExtractorSource, match: number): { pattern: string } | { problem: string } {
  let regex: string;
  let group = 1;
  if ('regex' in source) {
    regex = source.regex;
    if (!regex) return { problem: 'it has no regular expression.' };
    const template = source.template.trim();
    const single = /^\$(\d+)\$$/.exec(template);
    if (template && !single) return { problem: `its template ${template} joins several parts; a value save keeps one group.` };
    if (single) group = Number(single[1]);
  } else {
    if (!source.left && !source.right) return { problem: 'it has no boundaries.' };
    regex = `${literal(source.left)}([\\s\\S]*?)${source.right ? literal(source.right) : '$'}`;
  }
  const flags = /^\(\?[ims]+\)/.exec(regex)?.[0] ?? '';
  regex = regex.slice(flags.length);
  const count = captures(regex).length;
  if (group > count) return { problem: `its template $${group}$ asks for a group the pattern does not have.` };
  if (count && (group !== 1 || match > 1) && /\\[1-9k]/.test(regex)) return { problem: 'its pattern refers back to its groups.' };
  let pattern = group === 0 ? (count ? onlyGroup(regex, 0) : regex) : group === 1 ? regex : onlyGroup(regex, group);
  if (match > 1) pattern = `(?:(?:${onlyGroup(regex, 0)})[\\s\\S]*?){${match - 1}}${group === 0 ? `(${pattern})` : `(?:${pattern})`}`;
  pattern = flags + pattern;
  try {
    regexOf(pattern);
  } catch {
    return { problem: `its pattern ${source && 'regex' in source ? source.regex : ''} is not valid in JavaScript.` };
  }
  return { pattern };
}
