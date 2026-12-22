/** "1:05" for 65 s, "1:02:03" past an hour. */
export function formatSeconds(seconds: number): string {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "412 ms", "4.2 ms". */
export const formatMs = (value: number) => (value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(1)} ms`);

/** Compact value: 1.2k, 950, 12.5. */
export function formatValue(value: number, unit: string): string {
  const text =
    Math.abs(value) >= 10_000 ? `${(value / 1000).toFixed(0)}k` : Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1)}k` : value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1);
  return unit === 'ms' ? `${text} ms` : `${text}${unit}`;
}
