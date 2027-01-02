import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';

export interface Shell {
  id: string;
  name: string;
  path: string;
  args: string[];
  env?: Record<string, string>;
}

/** What is known of the computer; replaced in tests. */
export interface ShellSource {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  exists: (file: string) => boolean;
  /** Names of the installed Linux distributions (Windows). */
  distributions: () => Promise<string[]>;
  /** The shells listed in /etc/shells. */
  listed: () => string[];
}

const WSL_MS = 4000;

export const thisComputer: ShellSource = {
  platform: process.platform,
  env: process.env,
  exists: existsSync,
  distributions: () =>
    new Promise((resolve) => {
      const wsl = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wsl.exe');
      if (!existsSync(wsl)) return resolve([]);
      // Without a distribution it prints help and fails. It writes UTF-16.
      execFile(wsl, ['-l', '-q'], { encoding: 'utf16le', timeout: WSL_MS, windowsHide: true }, (error, output) => resolve(error ? [] : distributionNames(output)));
    }),
  listed: () => {
    try {
      return readFileSync('/etc/shells', 'utf8').split('\n').map((line) => line.trim()).filter((line) => line.startsWith('/'));
    } catch {
      return [];
    }
  },
};

/** Docker's own distributions have no shell to work in. */
export const distributionNames = (output: string) =>
  output
    .replace(/[\uFEFF\0]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((name) => name && !name.startsWith('docker-desktop'));

/** The shells of this computer; the first one is the default. */
export const findShells = (source: ShellSource = thisComputer): Promise<Shell[]> => (source.platform === 'win32' ? windowsShells(source) : Promise.resolve(posixShells(source)));

async function windowsShells({ env, exists, distributions }: ShellSource): Promise<Shell[]> {
  const variable = (name: string) => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const folders = (variable('Path') ?? '').split(';').map((folder) => folder.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const inPath = (file: string) => folders.map((folder) => win32.join(folder, file));
  const first = (files: Array<string | undefined>) => files.find((file) => file !== undefined && exists(file));
  const under = (name: string, ...rest: string[]) => {
    const folder = variable(name);
    return folder ? win32.join(folder, ...rest) : undefined;
  };
  const system = win32.join(variable('SystemRoot') ?? 'C:\\Windows', 'System32');
  const shells: Shell[] = [];
  const add = (id: string, name: string, file: string | undefined, args: string[] = [], extra?: Record<string, string>) => {
    if (file) shells.push({ id, name, path: file, args, ...(extra && { env: extra }) });
  };

  add('pwsh', 'PowerShell 7', first([under('ProgramFiles', 'PowerShell', '7', 'pwsh.exe'), under('LOCALAPPDATA', 'Microsoft', 'WindowsApps', 'pwsh.exe'), ...inPath('pwsh.exe')]), ['-NoLogo']);
  add('powershell', 'Windows PowerShell', first([win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')]), ['-NoLogo']);
  add('cmd', 'Command Prompt', first([variable('ComSpec'), win32.join(system, 'cmd.exe')]));
  // git.exe is in <Git>\cmd; the bash.exe of System32 is the one of WSL.
  const git = first(inPath('git.exe'));
  const bash = first([
    git && win32.join(win32.dirname(win32.dirname(git)), 'bin', 'bash.exe'),
    under('ProgramFiles', 'Git', 'bin', 'bash.exe'),
    under('LOCALAPPDATA', 'Programs', 'Git', 'bin', 'bash.exe'),
  ]);
  // Stays in the start folder instead of going to the home folder.
  add('git-bash', 'Git Bash', bash, ['--login', '-i'], { CHERE_INVOKING: '1' });
  for (const name of await distributions()) add(`wsl:${name}`, `${name} (WSL)`, win32.join(system, 'wsl.exe'), ['-d', name]);
  return shells;
}

const POSIX_SHELLS = ['zsh', 'bash', 'fish', 'pwsh', 'nu'];
const POSIX_FOLDERS = ['/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin', '/usr/bin', '/bin'];

function posixShells({ platform, env, exists, listed }: ShellSource): Shell[] {
  const own = env.SHELL && posix.isAbsolute(env.SHELL) && exists(env.SHELL) ? env.SHELL : null;
  const known = [...listed(), ...POSIX_FOLDERS.flatMap((folder) => POSIX_SHELLS.map((name) => posix.join(folder, name)))].filter((file) => POSIX_SHELLS.includes(posix.basename(file)));
  // The user's own first, then one of each name.
  const files = new Map<string, string>();
  for (const file of own ? [own, ...known] : known) {
    if (!files.has(posix.basename(file)) && exists(file)) files.set(posix.basename(file), file);
  }
  if (files.size === 0 && exists('/bin/sh')) files.set('sh', '/bin/sh');
  return [...files].map(([name, file]) => ({
    id: name,
    name: name === 'pwsh' ? 'PowerShell' : name,
    path: file,
    // As the Terminal app of macOS does: apps there do not get the PATH of the user's shell.
    args: platform === 'darwin' && ['zsh', 'bash', 'fish', 'sh'].includes(name) ? ['-l'] : [],
  }));
}
