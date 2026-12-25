import { execFile } from 'node:child_process';

const TIMEOUT_MS = 5000;

let known: Promise<string> | null = null;

/**
 * The PATH of the user's shell. Apps started from the Finder or a desktop
 * launcher get a short one, without Homebrew, nvm and others, so programs
 * such as npx would not be found.
 */
export function loginPath(): Promise<string> {
  known ??= readLoginPath();
  return known;
}

function readLoginPath(): Promise<string> {
  const own = process.env.PATH ?? '';
  if (process.platform === 'win32') return Promise.resolve(own);
  return new Promise((resolve) => {
    // Interactive too: nvm and others are often set up in .zshrc or .bashrc.
    const child = execFile(process.env.SHELL || '/bin/sh', ['-ilc', 'command env'], { timeout: TIMEOUT_MS, killSignal: 'SIGKILL' }, (_error, output) =>
      resolve(joinPaths(/^PATH=(.*)$/m.exec(output)?.[1] ?? '', own)),
    );
    child.stdin?.end();
  });
}

export const joinPaths = (...paths: string[]) => [...new Set(paths.flatMap((path) => path.split(':')).filter(Boolean))].join(':');
