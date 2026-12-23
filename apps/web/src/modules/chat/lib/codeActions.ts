const SQL = new Set(['sql', 'postgresql', 'postgres', 'pgsql', 'plpgsql', 'mysql', 'mariadb', 'tsql', 't-sql', 'mssql', 'plsql', 'oracle', 'sqlite', 'clickhouse', 'db2']);
const MONGO = new Set(['mongosh', 'mongodb', 'mongo']);
const SCRIPT = new Set(['javascript', 'js']);
const SHELL = new Set(['', 'bash', 'sh', 'shell', 'zsh', 'console', 'curl', 'powershell', 'cmd', 'http']);

/** First word of the info string ("SQL title=x"). */
export const languageOf = (info: string | undefined) => (info ?? '').trim().split(/[\s,{]/)[0].toLowerCase();

/** Name the highlighter knows the language by. */
export const highlightName = (language: string) => (SQL.has(language) ? 'sql' : MONGO.has(language) ? 'javascript' : language);

/** The command without comments and a prompt before it; null when it is not one cURL command. */
export function curlIn(code: string): string | null {
  const lines = code.trim().split('\n');
  while (lines.length && (!lines[0].trim() || /^\s*#/.test(lines[0]))) lines.shift();
  const command = lines.join('\n').replace(/^\s*[$>]\s+(?=curl)/, '');
  if (!/^\s*curl(\.exe)?\s/i.test(command)) return null;
  return command.split('\n').slice(1).some((line) => /^\s*(\$\s+)?curl(\.exe)?\s/i.test(line)) ? null : command;
}

/** Which tool can open a code block of an answer. */
export function codeAction(language: string, code: string, mongo: boolean): 'sql' | 'curl' | null {
  if (SQL.has(language) || MONGO.has(language) || (mongo && SCRIPT.has(language))) return 'sql';
  return SHELL.has(language) && curlIn(code) ? 'curl' : null;
}
