/** Splits a line as shells do: by spaces, except in quotes. A backslash only escapes quotes, as Windows paths are full of them. */
export function splitArguments(text: string): string[] {
  const list: string[] = [];
  let current: string | null = null;
  let quote: string | null = null;
  for (let index = 0; index < text.length; index++) {
    const letter = text[index];
    if (letter === '\\' && (text[index + 1] === '"' || (text[index + 1] === "'" && quote !== '"'))) current = (current ?? '') + text[++index];
    else if (quote) {
      if (letter === quote) quote = null;
      else current += letter;
    } else if (letter === '"' || letter === "'") {
      quote = letter;
      current ??= '';
    } else if (/\s/.test(letter)) {
      if (current !== null) list.push(current);
      current = null;
    } else current = (current ?? '') + letter;
  }
  if (quote) throw new Error(`A quote (${quote}) is not closed in: ${text}`);
  if (current !== null) list.push(current);
  return list;
}

/** The variables of a .env file. */
export function parseEnvFile(text: string): Record<string, string> {
  const variables: Record<string, string> = {};
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([^\s=#]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, name, value] = match;
    const quoted = /^(["'`])(.*?)\1\s*(?:#.*)?$/.exec(value);
    if (!quoted) variables[name] = value.replace(/\s+#.*$/, '').replace(/^#.*$/, '');
    else variables[name] = quoted[1] === '"' ? quoted[2].replaceAll('\\n', '\n') : quoted[2];
  }
  return variables;
}
