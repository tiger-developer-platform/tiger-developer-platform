import { BadRequestException, ForbiddenException, Injectable, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import type { OpenTerminalPayload, RunningTerminal, TerminalEvent, TerminalInfo, TerminalShells } from '@tiger-developer-platform/contracts';
import type { IPty } from 'node-pty';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { SESSION_TOKEN_ENV } from '../../core/auth/session-token.guard';
import { OutputHistory } from './output-history';
import { runningPrograms } from './running-programs';
import { findShells, type Shell } from './shells';
import { terminalEnvironment } from './terminal-environment';

/** Output is sent in pieces collected for this long: many small ones cost more than they help. */
const COLLECT_MS = 4;
/** Between asking a shell to end and ending it. */
const KILL_MS = 2000;
/** The same for a program of a task, which may have more to finish. */
const STOP_MS = 10_000;
/** A shell that ends this soon could not start, or its settings have an error. */
const EARLY_MS = 2000;
/** And when the app closes; the service itself has 5 seconds. */
const QUIT_MS = 3_000;
const MAX_TERMINALS = 50;

/** A window that shows the terminals. */
export interface TerminalWatcher {
  /** False when it cannot keep up: the output waits until `resume`. */
  send(event: TerminalEvent): boolean;
  end(): void;
}

export interface TaskCommand {
  file: string;
  /** On Windows also as one text, for programs with quoting of their own. */
  args: string[] | string;
  cwd: string;
  /** In addition to the environment of a terminal. */
  env: Record<string, string>;
}

/** What a task does in its terminal. */
export interface TaskContext {
  /** Aborted when the user stops it or closes the terminal. */
  signal: AbortSignal;
  /** Writes a line of the app's own. */
  print: (text: string) => void;
  /** Runs a program to its end, and gives its exit code. */
  exec: (command: TaskCommand) => Promise<number>;
}

export interface TaskOptions {
  name: string;
  /** Gives the exit code to show. */
  work: (context: TaskContext) => Promise<number>;
  onEnd: (code: number) => void;
  /** Runs it again, and gives the terminal it is in then. */
  restart: () => Promise<string>;
  /** A terminal that this one takes the place of. */
  replaces?: string;
}

interface Terminal {
  info: TerminalInfo;
  /** Null between the programs of a task. */
  pty: IPty | null;
  task: { abort: AbortController; restart: () => Promise<string> } | null;
  history: OutputHistory;
  /** Collected, not sent yet. */
  pending: string;
  timer: NodeJS.Timeout | null;
  startedAt: number;
}

/** In the packaged app on Windows it starts a thread from a file of its own, which has to be outside the archive. */
function loadPty(): typeof import('node-pty') {
  const load = createRequire(__filename);
  const file = load.resolve('node-pty');
  return load(process.platform === 'win32' ? file.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked') : file) as typeof import('node-pty');
}

/**
 * The shells behind the terminal panel. They run until they are closed or the
 * app ends; a page that loads again gets their last output.
 */
@Injectable()
export class TerminalsService implements OnModuleDestroy {
  private readonly terminals = new Map<string, Terminal>();
  private readonly watchers = new Set<TerminalWatcher>();
  private readonly paused = new Set<Terminal>();
  private found: Promise<Shell[]> | null = null;

  /** Looked for each time the list is asked for, as one may have been installed meanwhile. */
  async shells(): Promise<TerminalShells> {
    this.found = findShells();
    const shells = await this.found;
    return { shells: shells.map(({ id, name, path: file }) => ({ id, name, path: file })), defaultId: shells[0]?.id ?? null };
  }

  async open(payload: OpenTerminalPayload): Promise<TerminalInfo> {
    // Without a token (only in development) any program could ask for a shell.
    if (!process.env[SESSION_TOKEN_ENV]) throw new ForbiddenException('The terminal works only in the desktop app.');
    if (this.terminals.size >= MAX_TERMINALS) throw new BadRequestException(`No more than ${MAX_TERMINALS} terminals can be open.`);
    const shells = await (this.found ??= findShells());
    const shell = shells.find((item) => item.id === payload.shell) ?? shells[0];
    if (!shell) throw new BadRequestException('No shell was found on this computer.');
    const folder = startFolder(payload.folder);

    let pty: IPty;
    try {
      pty = loadPty().spawn(shell.path, shell.args, {
        name: 'xterm-256color',
        cols: payload.cols,
        rows: payload.rows,
        cwd: folder,
        env: { ...terminalEnvironment(process.env), ...shell.env },
      });
    } catch (error) {
      throw new BadRequestException(`${shell.name} could not be started: ${error instanceof Error ? error.message : String(error)}`);
    }

    const info: TerminalInfo = { id: randomUUID(), name: this.freeName(shell.name), shellPath: shell.path, cols: payload.cols, rows: payload.rows, exit: null, task: false };
    const terminal: Terminal = { info, pty, task: null, history: new OutputHistory(), pending: '', timer: null, startedAt: Date.now() };
    this.terminals.set(info.id, terminal);
    this.send({ type: 'terminal', terminal: info });
    pty.onData((data) => this.collect(terminal, data));
    pty.onExit(({ exitCode }) => {
      this.flush(terminal);
      this.paused.delete(terminal);
      info.exit = { code: exitCode, early: Date.now() - terminal.startedAt < EARLY_MS };
      if (this.terminals.has(info.id)) this.send({ type: 'terminal', terminal: info });
    });
    return info;
  }

  /** Runs programs in a terminal of their own, which stays when they have ended. */
  startTask({ name, work, onEnd, restart, replaces }: TaskOptions): TerminalInfo {
    if (!process.env[SESSION_TOKEN_ENV]) throw new ForbiddenException('Programs can be run only in the desktop app.');
    if (this.terminals.size >= MAX_TERMINALS) throw new BadRequestException(`No more than ${MAX_TERMINALS} terminals can be open.`);
    const replaced = replaces === undefined ? undefined : this.terminals.get(replaces);
    if (replaced) this.terminals.delete(replaced.info.id);
    const abort = new AbortController();
    const info: TerminalInfo = { id: randomUUID(), name: this.freeName(name), shellPath: name, cols: 120, rows: 30, exit: null, task: true };
    const terminal: Terminal = { info, pty: null, task: { abort, restart }, history: new OutputHistory(), pending: '', timer: null, startedAt: Date.now() };
    this.terminals.set(info.id, terminal);
    this.send({ type: 'terminal', terminal: info });
    // Afterwards, as the panel closes without any terminal.
    if (replaced) this.forget(replaced);
    const print = (text: string) => this.collect(terminal, `${text.replace(/\r?\n/g, '\r\n')}\r\n`);
    const exec: TaskContext['exec'] = ({ file, args, cwd, env }) =>
      new Promise((resolve) => {
        abort.signal.throwIfAborted();
        const pty = loadPty().spawn(file, args, { name: 'xterm-256color', cols: info.cols, rows: info.rows, cwd, env: withVariables(terminalEnvironment(process.env), env) });
        terminal.pty = pty;
        const onAbort = () => stopProgram(terminal, pty);
        abort.signal.addEventListener('abort', onAbort, { once: true });
        pty.onData((data) => this.collect(terminal, data));
        pty.onExit(({ exitCode, signal }) => {
          abort.signal.removeEventListener('abort', onAbort);
          terminal.pty = null;
          this.paused.delete(terminal);
          if (signal && !abort.signal.aborted) print(`\x1b[2mIt was ended by the signal ${signal}.\x1b[0m`);
          // As shells do for a program that was ended by a signal.
          if (signal) resolve(128 + signal);
          else resolve(exitCode);
        });
      });
    void work({ signal: abort.signal, print, exec })
      .catch((error: unknown) => {
        if (!abort.signal.aborted) print(`\x1b[31m${error instanceof Error ? error.message : String(error)}\x1b[0m`);
        return 1;
      })
      .then((code) => {
        print(`\r\n\x1b[2m${abort.signal.aborted ? 'Stopped' : 'Finished'} with exit code ${code}\x1b[0m`);
        this.flush(terminal);
        info.exit = { code, early: false };
        if (this.terminals.has(info.id)) this.send({ type: 'terminal', terminal: info });
        onEnd(code);
      });
    return info;
  }

  /** Asks the program of a task to end; the second time it is ended at once. */
  stopTask(id: string): void {
    const terminal = this.get(id);
    if (!terminal.task || terminal.info.exit) return;
    if (terminal.task.abort.signal.aborted) {
      if (terminal.pty) signalAll(terminal.pty, 'SIGKILL');
    } else terminal.task.abort.abort(new Error('Stopped.'));
  }

  async restartTask(id: string): Promise<string> {
    return (await this.get(id).task?.restart()) ?? id;
  }

  write(id: string, data: string): void {
    const { pty, info } = this.get(id);
    if (!info.exit) pty?.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const { pty, info } = this.get(id);
    if (info.exit || (info.cols === cols && info.rows === rows)) return;
    try {
      pty?.resize(cols, rows);
    } catch {
      // It has just ended.
      return;
    }
    Object.assign(info, { cols, rows });
  }

  rename(id: string, name: string): TerminalInfo {
    const { info } = this.get(id);
    info.name = name;
    this.send({ type: 'terminal', terminal: info });
    return info;
  }

  close(id: string): void {
    const terminal = this.get(id);
    this.terminals.delete(id);
    this.forget(terminal);
  }

  private forget(terminal: Terminal): void {
    this.paused.delete(terminal);
    end(terminal);
    this.send({ type: 'closed', id: terminal.info.id });
  }

  has(id: string): boolean {
    return this.terminals.has(id);
  }

  async running(): Promise<RunningTerminal[]> {
    const open = [...this.terminals.values()].filter(({ info }) => !info.exit);
    const programs = await runningPrograms(open.flatMap(({ task, pty }) => (pty && !task ? [pty.pid] : [])));
    return open.flatMap(({ info, pty, task }) => {
      if (task) return [{ id: info.id, name: 'the terminal', program: info.name }];
      const program = pty && programs.get(pty.pid);
      return program ? [{ id: info.id, name: info.name, program }] : [];
    });
  }

  /** Sends what there is, then everything that happens. Returns the function that stops it. */
  watch(watcher: TerminalWatcher): () => void {
    const terminals = [...this.terminals.values()];
    // What was collected is sent to the others now, and is in the replay of this one.
    for (const terminal of terminals) this.flush(terminal);
    watcher.send({ type: 'start', terminals: terminals.map(({ info }) => info) });
    for (const { info, history } of terminals) watcher.send({ type: 'replay', id: info.id, data: history.text() });
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
      this.resume();
    };
  }

  /** A window has caught up, or is gone. */
  resume(): void {
    for (const { pty } of this.paused) pty?.resume();
    this.paused.clear();
  }

  async onModuleDestroy(): Promise<void> {
    const tasks = [...this.terminals.values()].filter(({ task }) => task);
    for (const terminal of this.terminals.values()) end(terminal);
    // Programs get a moment to finish; none goes on without the app.
    for (const end = Date.now() + QUIT_MS; Date.now() < end && tasks.some(({ pty }) => pty); ) await delay(50);
    for (const { pty } of tasks) if (pty) signalAll(pty, 'SIGKILL');
    this.terminals.clear();
    // An open answer would hold up the end of the service.
    for (const watcher of this.watchers) watcher.end();
    this.watchers.clear();
  }

  private get(id: string): Terminal {
    const terminal = this.terminals.get(id);
    if (!terminal) throw new NotFoundException('This terminal is closed.');
    return terminal;
  }

  private collect(terminal: Terminal, data: string): void {
    terminal.pending += data;
    terminal.timer ??= setTimeout(() => this.flush(terminal), COLLECT_MS);
  }

  private flush(terminal: Terminal): void {
    if (terminal.timer) clearTimeout(terminal.timer);
    terminal.timer = null;
    const data = terminal.pending;
    if (!data) return;
    terminal.pending = '';
    terminal.history.add(data);
    if (!this.terminals.has(terminal.info.id)) return;
    // A program that prints faster than the window can show waits, as in any terminal.
    if (!this.send({ type: 'data', id: terminal.info.id, data }) && !terminal.info.exit) {
      if (!terminal.pty) return;
      this.paused.add(terminal);
      terminal.pty.pause();
    }
  }

  private send(event: TerminalEvent): boolean {
    let ready = true;
    for (const watcher of this.watchers) ready = watcher.send(event) && ready;
    return ready;
  }

  /** zsh, zsh 2, zsh 3 … */
  private freeName(name: string): string {
    const used = new Set([...this.terminals.values()].map(({ info }) => info.name));
    for (let number = 1; ; number++) {
      const candidate = number === 1 ? name : `${name} ${number}`;
      if (!used.has(candidate)) return candidate;
    }
  }
}

function startFolder(folder: string | undefined): string {
  const chosen = folder?.trim();
  if (!chosen) return homedir();
  const full = /^~(?=$|[\\/])/.test(chosen) ? path.join(homedir(), chosen.slice(1)) : chosen;
  if (!path.isAbsolute(full) || !statSync(full, { throwIfNoEntry: false })?.isDirectory()) {
    throw new BadRequestException(`The start folder "${chosen}" was not found. Change it in Settings → Terminal.`);
  }
  return full;
}

/** Ends the shell and what runs in it, as closing a terminal window does. */
function end({ pty, info, task }: Terminal): void {
  if (info.exit) return;
  if (task) {
    task.abort.abort(new Error('Closed.'));
    return;
  }
  if (!pty) return;
  const kill = (signal?: string) => {
    if (info.exit) return;
    try {
      pty.kill(signal);
    } catch {
      // It has ended.
    }
  };
  if (process.platform === 'win32') return kill();
  // Paused output would keep it from ending.
  pty.resume();
  kill('SIGHUP');
  setTimeout(() => kill('SIGKILL'), KILL_MS).unref();
}

/** Names are the same in any case on Windows, where it has "Path". */
function withVariables(env: Record<string, string>, more: Record<string, string>): Record<string, string> {
  const names = new Set(Object.keys(more).map((name) => name.toLowerCase()));
  const kept = process.platform === 'win32' ? Object.fromEntries(Object.entries(env).filter(([name]) => !names.has(name.toLowerCase()))) : env;
  return { ...kept, ...more };
}

/** With everything it has started, such as the Java of a build tool. */
function signalAll(pty: IPty, signal: NodeJS.Signals): void {
  try {
    if (process.platform === 'win32') pty.kill();
    else process.kill(-pty.pid, signal);
  } catch {
    // It has ended.
  }
}

/** Ends a program the way that lets it finish its work, and after a while in any case. */
function stopProgram(terminal: Terminal, pty: IPty): void {
  // Paused output would keep it from ending.
  pty.resume();
  // Windows has no signals; there Ctrl+C is what a program can react to.
  if (process.platform === 'win32') pty.write('\x03');
  else signalAll(pty, 'SIGTERM');
  setTimeout(() => {
    if (terminal.pty === pty) signalAll(pty, 'SIGKILL');
  }, STOP_MS).unref();
}
