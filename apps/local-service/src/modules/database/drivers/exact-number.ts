/**
 * A number the database wrote as text: a JavaScript number where that holds it
 * exactly, else the text. Above about 16 digits a JavaScript number is rounded:
 * 202112010000000044 would become 202112010000000030.
 */
export function exactNumber(text: string): number | string {
  const value = Number(text);
  if (/^-?\d+$/.test(text)) return Number.isSafeInteger(value) ? value : text;
  const parts = /^(-?)(\d*)\.(\d+)$/.exec(text);
  // Written with an exponent, or not a number.
  if (!parts) return Number.isFinite(value) ? value : text;
  const [, sign, whole, fraction] = parts;
  const digits = (whole + fraction).replace(/^0+/, '').length;
  return digits <= 15 ? value : `${sign}${whole || '0'}.${fraction}`;
}
