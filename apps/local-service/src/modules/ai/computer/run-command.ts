import { type ChildProcess, spawn } from 'node:child_process';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';

import { loginPath } from '../mcp/login-path';

/** Longest output kept: the start, and the end, where errors are. */
const HEAD = 15_000;
const TAIL = 40_000;
/** The end of the output, shown while the command runs. */
const LIVE = 8_000;
const LIVE_MS = 250;
/** Between asking a program to end and ending it. */
const KILL_MS = 3000;
/** A program left in the background can keep the output open. */
const DRAIN_MS = 500;

export interface CommandResult {
  output: string;
  /** Null when a signal ended it. */
  code: number | null;
  end: 'exit' | 'stopped' | 'timeout';
}

const windows = process.platform === 'win32';

/** The shell commands are written for: the user's own if it understands sh. */
export const shellName = () => (windows ? 'powershell' : path.basename(posixShell()));
const posixShell = () => (/\/(zsh|bash)$/.test(process.env.SHELL ?? '') ? process.env.SHELL! : '/bin/sh');

/** Without the variables of the app itself, which hold its session token. */
export const commandEnvironment = (source: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(source).filter(([name]) => !/^(TIGER_|ELECTRON_|LOCAL_SERVICE_|NODE_OPTIONS$|NODE_ENV$)/i.test(name)));

function start(command: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess {
  const stdio = ['ignore' as const, 'pipe' as const, 'pipe' as const];
  if (windows) {
    const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }`;
    return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { cwd, env, stdio, windowsHide: true });
  }
  // A session of its own: it can be ended with all it started, and has no terminal to ask for a password in.
  return spawn(posixShell(), ['-c', command], { cwd, env, stdio, detached: true });
}

function kill(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    if (windows) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined);
    else process.kill(-child.pid, signal);
  } catch {
    // It has ended.
  }
}

/** Runs a command of the user's shell. Input is closed, so a program that asks something fails instead of waiting. */
export async function runCommand(command: string, cwd: string, options: { signal: AbortSignal; timeoutMs: number; onOutput: (output: string) => void }): Promise<CommandResult> {
  const env = commandEnvironment(process.env);
  if (!windows) env.PATH = await loginPath();
  options.signal.throwIfAborted();
  const child = start(command, cwd, env);
  const output = new Output();
  let end: CommandResult['end'] = 'exit';
  const stop = (reason: CommandResult['end']) => {
    if (end !== 'exit') return;
    end = reason;
    kill(child, 'SIGTERM');
    setTimeout(() => kill(child, 'SIGKILL'), KILL_MS).unref();
  };
  const onAbort = () => stop('stopped');
  const timer = setTimeout(() => stop('timeout'), options.timeoutMs);
  let live: NodeJS.Timeout | null = null;
  for (const stream of [child.stdout!, child.stderr!]) {
    const decoder = new StringDecoder('utf8');
    stream.on('data', (data: Buffer) => {
      output.add(decoder.write(data));
      live ??= setTimeout(() => {
        live = null;
        options.onOutput(output.live());
      }, LIVE_MS);
    });
    stream.on('error', () => undefined);
  }
  options.signal.addEventListener('abort', onAbort, { once: true });
  try {
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    await Promise.race([closed, delay(DRAIN_MS, undefined, { ref: false })]);
    return { output: output.text(), code, end };
  } finally {
    clearTimeout(timer);
    if (live) clearTimeout(live);
    options.signal.removeEventListener('abort', onAbort);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

/** Collects output without keeping all of a long one. */
class Output {
  private head = '';
  private tail = '';
  private left = 0;

  add(text: string): void {
    const room = Math.max(0, HEAD - this.head.length);
    this.head += text.slice(0, room);
    this.tail += text.slice(room);
    // Not on every piece, which would copy the end each time.
    if (this.tail.length > TAIL * 2) this.trim();
  }

  private trim(): void {
    const over = this.tail.length - TAIL;
    if (over <= 0) return;
    this.left += over;
    this.tail = this.tail.slice(over);
  }

  text(): string {
    this.trim();
    return this.left ? `${plainOutput(this.head)}\n\n[Left out: ${this.left} characters]\n\n${plainOutput(this.tail)}` : plainOutput(this.head + this.tail);
  }

  live(): string {
    return plainOutput((this.head + this.tail).slice(-LIVE));
  }
}

/** Output as a terminal leaves it: without colors, and with progress lines only in their last state. */
export function plainOutput(text: string): string {
  return (
    text
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g, '')
      .split('\n')
      .map((line) => line.replace(/\r+$/, '').replace(/^.*\r/s, ''))
      .join('\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  );
}
