import { execFile, spawn, type ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';

/** A program to run, without a shell. */
export interface Command {
  file: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/** What belongs to the app or would change how a server starts; it gets none of it. */
const NOT_PASSED = /^(TIGER_|ELECTRON_|NODE_|npm_|KAFKA_|PG|POSTGRES_|JAVA_TOOL_OPTIONS$|_JAVA_OPTIONS$|JDK_JAVA_OPTIONS$|CLASSPATH$|LC_|LANG$|LANGUAGE$|.*(TOKEN|SECRET|PASSWORD|API_KEY)$)/i;

/**
 * Runs the program in place of the shell, next to a small watcher. File descriptor 3 is a
 * pipe from the app: a line on it ends the watcher, and when it closes without one the app
 * is gone (also after a crash), so the watcher stops the program.
 */
const GUARD = 'sig=$1; wait=$2; shift 2; { if ! read -r _; then sleep "$wait"; kill -s "$sig" $$; n=0; while [ $n -lt 10 ] && kill -0 $$; do sleep 1; n=$((n+1)); done; kill -s KILL $$; fi; } <&3 >/dev/null 2>&1 & exec "$@" 3<&-';

/**
 * Starts a program that does not outlive the app. On Windows, Node.js puts children in a
 * job that ends with it, so nothing more is needed there.
 * `linger`: seconds it goes on when the app is gone, for others that still need it.
 * `input`: the app writes to it.
 */
export function spawnGuarded(command: Command, signal: NodeJS.Signals = 'SIGTERM', linger = 0, input = false): ChildProcess {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !NOT_PASSED.test(name)));
  const options = { cwd: command.cwd, env: { ...inherited, ...command.env }, windowsHide: true };
  const stdin = input ? 'pipe' : 'ignore';
  if (process.platform === 'win32') return spawn(command.file, command.args, { ...options, stdio: [stdin, 'pipe', 'pipe'] });
  const child = spawn('/bin/sh', ['-c', GUARD, 'sh', signal.replace('SIG', ''), String(linger), command.file, ...command.args], { ...options, stdio: [stdin, 'pipe', 'pipe', 'pipe'] });
  const guard = child.stdio[3] as Writable;
  // The watcher may be gone already.
  guard.on('error', () => undefined);
  child.once('exit', () => guard.end('done\n'));
  return child;
}

/** Runs a program to its end. Aborting stops it. */
export function runTool(command: Command, signal: AbortSignal, onOutput?: (chunk: Buffer) => void): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawnGuarded(command);
    const chunks: Buffer[] = [];
    let size = 0;
    const take = (chunk: Buffer) => {
      onOutput?.(chunk);
      if (size < 1_000_000) chunks.push(chunk);
      size += chunk.length;
    };
    const abort = () => child.kill();
    signal.addEventListener('abort', abort, { once: true });
    child.stdout!.on('data', take);
    child.stderr!.on('data', take);
    child.once('error', (error) => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (signal.aborted) reject(signal.reason as Error);
      else resolve({ code, output: Buffer.concat(chunks).toString('utf8') });
    });
  });
}

const output = (file: string, args: string[]) => new Promise<string>((resolve) => execFile(file, args, { windowsHide: true, timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : stdout)));

/** Memory of each of the processes with everything they started, in bytes. Empty on Windows, where it takes too long to ask. */
export async function memoryOf(pids: number[]): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  if (process.platform === 'win32' || !pids.length) return result;
  const rows = (await output('ps', ['-axo', 'pid=,ppid=,rss='])).split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const children = new Map<number, number[]>();
  const own = new Map<number, number>();
  for (const [pid, parent, kilobytes] of rows) {
    if (!pid) continue;
    own.set(pid, kilobytes * 1024);
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const total = (pid: number): number => (own.get(pid) ?? 0) + (children.get(pid) ?? []).reduce((sum, child) => sum + total(child), 0);
  for (const pid of pids) if (own.has(pid)) result.set(pid, total(pid));
  return result;
}
