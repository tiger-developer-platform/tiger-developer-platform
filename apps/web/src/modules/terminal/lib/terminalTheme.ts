import type { ITheme } from '@xterm/xterm';

import { isDarkTheme, type ResolvedTheme } from '../../../core/lib/theme';

const DARK: ITheme = {
  black: '#3b4048', red: '#f14c4c', green: '#23d18b', yellow: '#e5c07b', blue: '#4d9df6', magenta: '#d670d6', cyan: '#29b8db', white: '#d4d4d4',
  brightBlack: '#7f8793', brightRed: '#ff7b72', brightGreen: '#56e0a4', brightYellow: '#f5e07a', brightBlue: '#79b8ff', brightMagenta: '#e599e5', brightCyan: '#5cd4ef', brightWhite: '#ffffff',
};

const LIGHT: ITheme = {
  black: '#24292f', red: '#c0272d', green: '#0a6b3b', yellow: '#7a5600', blue: '#0451a5', magenta: '#a3139e', cyan: '#04647f', white: '#565b63',
  brightBlack: '#6a717b', brightRed: '#cd3131', brightGreen: '#107c41', brightYellow: '#8a6200', brightBlue: '#1d63c4', brightMagenta: '#bc2fb7', brightCyan: '#067d9e', brightWhite: '#3a3f46',
};

/** The colors of the app's theme, read from the page. */
export function terminalTheme(theme: ResolvedTheme): ITheme {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const background = color('--c-111318', '#111318');
  const foreground = color('--c-d5d8df', '#d5d8df');
  const accent = color('--c-60a5fa', '#60a5fa');
  return {
    ...(isDarkTheme(theme) ? DARK : LIGHT),
    background,
    foreground,
    cursor: accent,
    cursorAccent: background,
    selectionBackground: `${accent}55`,
    scrollbarSliderBackground: `${foreground}26`,
    scrollbarSliderHoverBackground: `${foreground}40`,
    scrollbarSliderActiveBackground: `${foreground}59`,
  };
}
