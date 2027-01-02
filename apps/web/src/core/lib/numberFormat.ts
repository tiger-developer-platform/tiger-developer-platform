/**
 * Display format of numbers in result grids. Only the display changes: copying,
 * exporting and editing use the database value. Numbers are formatted as text, digit
 * by digit, so large and exact ones lose nothing.
 */

export type NumberPreset = 'system' | 'comma' | 'dot' | 'space' | 'raw';

interface Separators {
  group: string;
  decimal: string;
}

const SEPARATORS: Record<'comma' | 'dot' | 'space', Separators> = {
  comma: { group: ',', decimal: '.' },
  dot: { group: '.', decimal: ',' },
  space: { group: '\u00a0', decimal: ',' },
};

export const NUMBER_PRESETS: Array<{ preset: NumberPreset; label: string }> = [
  { preset: 'system', label: 'As set on this computer' },
  { preset: 'comma', label: '1,234,567.89' },
  { preset: 'dot', label: '1.234.567,89' },
  { preset: 'space', label: '1 234 567,89' },
  { preset: 'raw', label: 'As returned by the database' },
];

export const DEFAULT_NUMBER_PRESET: NumberPreset = 'system';

export const normalizeNumberPreset = (value: unknown): NumberPreset => NUMBER_PRESETS.find((item) => item.preset === value)?.preset ?? DEFAULT_NUMBER_PRESET;

function systemSeparators(locale?: string): Separators {
  const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts(1234567.5);
  const find = (type: string, fallback: string) => parts.find((part) => part.type === type)?.value ?? fallback;
  return { group: find('group', ','), decimal: find('decimal', '.') };
}

/** No exponents, and no leading zeros: those belong to codes, such as 00042. */
const PLAIN_NUMBER = /^([+-]?)(0|[1-9]\d*)?(?:\.(\d+))?$/;

/** Returns a function that formats a number given as text; it returns null for anything else. */
export function numberFormatter(preset: NumberPreset, locale?: string): (text: string) => string | null {
  if (preset === 'raw') return () => null;
  const { group, decimal } = preset === 'system' ? systemSeparators(locale) : SEPARATORS[preset];
  return (text) => {
    const [matched, sign, whole = '', fraction] = PLAIN_NUMBER.exec(text) ?? [];
    if (matched === undefined || (!whole && fraction === undefined)) return null;
    return `${sign}${whole.replace(/\B(?=(\d{3})+$)/g, group)}${fraction === undefined ? '' : `${decimal}${fraction}`}`;
  };
}
