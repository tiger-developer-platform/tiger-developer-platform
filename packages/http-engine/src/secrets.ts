/*
 * Finding secrets in requests and responses, to hide them before anything is
 * kept or sent elsewhere: values known to be secret, and fields whose name
 * says they are.
 */

export const MASK = '••••••';
/** Shorter secrets are not searched for in texts: they would match everywhere. */
export const MIN_SECRET = 4;

/** Names of headers, fields and variables that hold secrets. */
export const SECRET_NAME = /authorization|cookie|token|secret|password|api[-_]?key/i;

const SECRET_KEYS = 'password|passwd|pwd|token|access_?token|refresh_?token|id_?token|client_?secret|secret|api[-_]?key';
const JSON_SECRET = new RegExp(`("(?:${SECRET_KEYS})"\\s*:\\s*")((?:[^"\\\\]|\\\\.)*)`, 'gi');
/** The same in JSON kept as a string of another JSON (servers that echo the body). */
const NESTED_JSON_SECRET = new RegExp(String.raw`(\\"(?:${SECRET_KEYS})\\"\s*:\s*\\")((?:\\\\\\"|\\[^"]|[^\\"])*)`, 'gi');
const FORM_SECRET = new RegExp(`((?:^|[?&])(?:${SECRET_KEYS})=)([^&#\\s]*)`, 'gi');

/** Replaces the given secrets in a text, also where they are escaped for a URL or JSON. */
export function secretReplacer(secrets: string[], replace: (found: string) => string): (text: string) => string {
  const forms = new Set(secrets.flatMap((secret) => [secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)]));
  // Longest first, so a secret that contains another is replaced whole.
  const known = [...forms].filter(Boolean).sort((a, b) => b.length - a.length);
  if (!known.length) return (text) => text;
  // In one pass, so a replacement is never searched again.
  const pattern = new RegExp(known.map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
  return (text) => text.replace(pattern, (found) => replace(found));
}

/** Replaces the values of fields such as "password" in JSON, form and query text. */
export function replaceSecretFields(text: string, replace: (found: string) => string): string {
  return [JSON_SECRET, NESTED_JSON_SECRET, FORM_SECRET].reduce(
    (result, pattern) => result.replace(pattern, (_match, prefix: string, value: string) => prefix + replace(value)),
    text,
  );
}
