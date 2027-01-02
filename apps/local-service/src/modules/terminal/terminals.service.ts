import { BadRequestException, ForbiddenException, Injectable, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import type { OpenTerminalPayload, RunningTerminal, TerminalEvent, TerminalInfo, TerminalShells } from '@tiger-developer-platform/contracts';
import type { IPty } from 'node-pty';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import * as path from 'node:path';

import { SESSION_TOKEN_ENV } from '../../core/auth/session-token.guard';
import { OutputHistory } from './output-history';
import { runningPrograms } from './running-programs';
import { findShells, type Shell } from './shells';
import { terminalEnvironment } from './terminal-environment';

/** Output is sent in pieces collected for this long: many small ones cost more than they help. */
const COLLECT_MS = 4;
/** Between asking a shell to end and ending it. */
const KILL_MS = 2000;
/** A shell that ends this soon could not start, or its settings have an error. */
const EARLY_MS = 2000;
const MAX_TERMINALS = 50;

/** A window that shows the terminals. */
export interface TerminalWatcher {
  /** False when it cannot keep up: the output waits until `resume`. */
  send(event: TerminalEvent): boolean;
  end(): void;
}

interface Terminal {
  info: TerminalInfo;
  pty: IPty;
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

    const info: TerminalInfo = { id: randomUUID(), name: this.freeName(shell.name), shellPath: shell.path, cols: payload.cols, rows: payload.rows, exit: null };
    const terminal: Terminal = { info, pty, history: new OutputHistory(), pending: '', timer: null, startedAt: Date.now() };
    this.terminals.set(info.id, terminal);
    this.send({ type: 'terminal', terminal: info });
    pty.onData((data) => {
      terminal.pending += data;
      terminal.timer ??= setTimeout(() => this.flush(terminal), COLLECT_MS);
    });
    pty.onExit(({ exitCode }) => {
      this.flush(terminal);
      this.paused.delete(terminal);
      info.exit = { code: exitCode, early: Date.now() - terminal.startedAt < EARLY_MS };
      if (this.terminals.has(info.id)) this.send({ type: 'terminal', terminal: info });
    });
    return info;
  }

  write(id: string, data: string): void {
    const { pty, info } = this.get(id);
    if (!info.exit) pty.write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    const { pty, info } = this.get(id);
    if (info.exit || (info.cols === cols && info.rows === rows)) return;
    try {
      pty.resize(cols, rows);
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
    this.paused.delete(terminal);
    end(terminal);
    this.send({ type: 'closed', id });
  }

  async running(): Promise<RunningTerminal[]> {
    const open = [...this.terminals.values()].filter(({ info }) => !info.exit);
    const programs = await runningPrograms(open.map(({ pty }) => pty.pid));
    return open.flatMap(({ info, pty }) => {
      const program = programs.get(pty.pid);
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
    for (const { pty } of this.paused) pty.resume();
    this.paused.clear();
  }

  onModuleDestroy(): void {
    for (const terminal of this.terminals.values()) end(terminal);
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
function end({ pty, info }: Terminal): void {
  if (info.exit) return;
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
