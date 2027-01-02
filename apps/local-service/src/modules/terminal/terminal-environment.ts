import { existsSync } from 'node:fs';

import { commandEnvironment } from '../../core/shell-environment';

/** Set by the AppImage the Linux app runs from; they would confuse programs started in the terminal. */
const APP_IMAGE = ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD'];

export function terminalEnvironment(source: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const env = Object.fromEntries(Object.entries(commandEnvironment(source)).filter((entry): entry is [string, string] => entry[1] !== undefined && !APP_IMAGE.includes(entry[0])));
  if (platform !== 'win32') env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'Tiger-Developer-Platform';
  // Apps opened from the Finder have no language, and shells then break letters outside ASCII.
  if (platform === 'darwin' && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = systemLanguage();
  return env;
}

function systemLanguage(): string {
  const language = `${Intl.DateTimeFormat().resolvedOptions().locale.replace('-', '_')}.UTF-8`;
  return existsSync(`/usr/share/locale/${language}`) ? language : 'en_US.UTF-8';
}
