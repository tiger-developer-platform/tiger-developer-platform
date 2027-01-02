import { execFile } from 'node:child_process';
import * as path from 'node:path';

const TIMEOUT_MS = 4000;

const output = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (_error, text) => resolve(text ?? ''));
  });

/** The program in front in each terminal, by the process id of its shell; none for a shell that waits for a command. */
export async function runningPrograms(shells: number[]): Promise<Map<number, string>> {
  if (shells.length === 0) return new Map();
  if (process.platform === 'win32') {
    const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const list = 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }';
    return windowsPrograms(shells, await output(powershell, ['-NoProfile', '-NonInteractive', '-Command', list]));
  }
  return posixPrograms(shells, await output('/bin/ps', ['-axo', 'pid=,tpgid=,comm=']));
}

/** From `pid tpgid command` lines: a terminal's foreground group is led by the program in front. */
export function posixPrograms(shells: number[], list: string): Map<number, string> {
  const processes = new Map<number, { front: number; name: string }>();
  for (const line of list.split('\n')) {
    const match = /^\s*(\d+)\s+(-?\d+)\s+(.+?)\s*$/.exec(line);
    if (match) processes.set(Number(match[1]), { front: Number(match[2]), name: path.posix.basename(match[3].replace(/^-/, '')) });
  }
  const running = new Map<number, string>();
  for (const shell of shells) {
    const front = processes.get(shell)?.front;
    if (front && front > 0 && front !== shell) running.set(shell, processes.get(front)?.name ?? 'A program');
  }
  return running;
}

/** What belongs to a terminal without the user having started it. */
const PART_OF_TERMINAL = /^(conhost|openconsole|wsl|wslhost|wslrelay)\.exe$/i;

/** From `pid parent name` lines: the first program below the shell. Git Bash starts a second bash, which is part of it. */
export function windowsPrograms(shells: number[], list: string): Map<number, string> {
  const names = new Map<number, string>();
  const children = new Map<number, number[]>();
  for (const line of list.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const [pid, parent] = [Number(match[1]), Number(match[2])];
    names.set(pid, match[3]);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const running = new Map<number, string>();
  for (const shell of shells) {
    // Process ids are used again, so a parent may look like a child of its own child.
    const seen = new Set([shell]);
    const queue = [shell];
    for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
      const name = names.get(pid) ?? '';
      if (pid !== shell && !PART_OF_TERMINAL.test(name) && name.toLowerCase() !== names.get(shell)?.toLowerCase()) {
        running.set(shell, name.replace(/\.exe$/i, ''));
        break;
      }
      for (const child of children.get(pid) ?? []) {
        if (!seen.has(child)) queue.push(child);
        seen.add(child);
      }
    }
  }
  return running;
}
