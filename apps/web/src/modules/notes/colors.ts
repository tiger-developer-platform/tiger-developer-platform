import type { NoteColor } from '@tiger-developer-platform/contracts';

/** Colors of notebooks and sections; mid tones that read on every theme. */
export const NOTE_COLORS: Record<NoteColor, { label: string; value: string }> = {
  blue: { label: 'Blue', value: '#3b82f6' },
  teal: { label: 'Teal', value: '#14b8a6' },
  green: { label: 'Green', value: '#22a559' },
  yellow: { label: 'Yellow', value: '#d9a514' },
  orange: { label: 'Orange', value: '#f97316' },
  red: { label: 'Red', value: '#ef4444' },
  pink: { label: 'Pink', value: '#ec4899' },
  purple: { label: 'Purple', value: '#a855f7' },
  gray: { label: 'Gray', value: '#808997' },
};

const ORDER = Object.keys(NOTE_COLORS) as NoteColor[];

export const colorValue = (color: NoteColor) => (NOTE_COLORS[color] ?? NOTE_COLORS.gray).value;

/** The color of the next new item, so neighbors differ (gray is only chosen by hand). */
export const nextColor = (count: number): NoteColor => ORDER[count % (ORDER.length - 1)];

/** Text colors of the editor (null: the theme's text color). */
export const TEXT_COLORS: Array<{ label: string; value: string | null }> = [
  { label: 'Default', value: null },
  ...(['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink'] as NoteColor[]).map((color) => NOTE_COLORS[color]),
];

/** Highlights: see-through, so the text stays readable on light and dark themes. */
export const HIGHLIGHTS: Array<{ label: string; value: string | null }> = [
  { label: 'None', value: null },
  { label: 'Yellow', value: 'rgba(234, 179, 8, 0.38)' },
  { label: 'Green', value: 'rgba(34, 197, 94, 0.32)' },
  { label: 'Blue', value: 'rgba(59, 130, 246, 0.35)' },
  { label: 'Pink', value: 'rgba(236, 72, 153, 0.32)' },
  { label: 'Orange', value: 'rgba(249, 115, 22, 0.35)' },
];
