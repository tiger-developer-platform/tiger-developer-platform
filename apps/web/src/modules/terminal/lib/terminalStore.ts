import type { TerminalEvent, TerminalInfo } from '@tiger-developer-platform/contracts';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITerminalOptions } from '@xterm/xterm';

import { terminalApi } from '../api';
import { inputQueue } from './inputQueue';
import { terminalKey } from './terminalKeys';

/**
 * The terminals of this page. They live outside of React, as their contents
 * have to stay while the panel is hidden or drawn again.
 */

export const isMac = window.desktopAPI ? window.desktopAPI.platform === 'darwin' : /Mac/.test(navigator.platform);

/** Output not drawn yet before more is read; the program then waits too. */
const MAX_UNDRAWN = 400_000;
const RESIZE_MS = 60;
const RETRY_MS = 1500;

export interface TerminalView {
  info: TerminalInfo;
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  element: HTMLDivElement;
  /** Title set by the program in it. */
  title: string;
}

export interface TerminalState {
  views: TerminalView[];
  activeId: string | null;
  /** The terminals of the service are known. */
  ready: boolean;
}

let state: TerminalState = { views: [], activeId: null, ready: false };
const listeners = new Set<() => void>();
const update = (patch: Partial<TerminalState>) => {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
};

export const terminalStore = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  getSnapshot: () => state,
};

let options: ITerminalOptions = {};
let copyOnSelect = false;
/** What the panel does for a key pressed in a terminal. */
let onAction: (action: 'find' | 'close', id: string) => void = () => undefined;

export function configureTerminals(next: ITerminalOptions, more: { copyOnSelect: boolean }) {
  options = next;
  copyOnSelect = more.copyOnSelect;
  for (const { term } of state.views) Object.assign(term.options, next);
}

export function setTerminalActions(handler: typeof onAction) {
  onAction = handler;
}

const viewOf = (id: string) => state.views.find((view) => view.info.id === id);
/** Terminals whose saved output is being drawn: what it makes them answer must not reach the shell. */
const replaying = new Set<string>();

const openLink = (event: MouseEvent, address: string) => {
  if ((isMac ? event.metaKey : event.ctrlKey) && /^https?:\/\//i.test(address)) window.open(address, '_blank', 'noopener');
};

export const copySelection = (term: Terminal) => {
  const text = term.getSelection();
  if (text) void navigator.clipboard.writeText(text).catch(() => undefined);
};

function createView(info: TerminalInfo): TerminalView {
  const { id } = info;
  const element = document.createElement('div');
  element.className = 'absolute inset-0';
  // The size it has in the service, as its output was made for that width.
  const term = new Terminal({ ...options, cols: info.cols, rows: info.rows, allowProposedApi: true, macOptionClickForcesSelection: true, linkHandler: { activate: openLink } });
  const fit = new FitAddon();
  const search = new SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  const hint = (text: string) => () => {
    element.title = text;
  };
  term.loadAddon(new WebLinksAddon(openLink, { hover: hint(`${isMac ? '⌘' : 'Ctrl'}+click to open the link`), leave: hint('') }));

  const type = inputQueue((data) => terminalApi.input(id, data));
  const send = (data: string) => {
    if (!replaying.has(id)) type(data);
  };
  term.onData((data) => {
    const info = viewOf(id)?.info;
    if (info?.exit) {
      if (data === '\r' && !info.task) void terminalApi.close(id).catch(() => undefined);
    } else send(data);
  });
  term.onSelectionChange(() => {
    if (copyOnSelect) copySelection(term);
  });
  term.onTitleChange((title) => update({ views: state.views.map((view) => (view.info.id === id ? { ...view, title } : view)) }));
  let timer: number | undefined;
  term.onResize(({ cols, rows }) => {
    // Not for every step of a drag: each makes the program draw its screen again.
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void terminalApi.resize(id, cols, rows).catch(() => undefined), RESIZE_MS);
  });
  term.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown') return true;
    const key = terminalKey(event, isMac, term.hasSelection());
    if (!key) return true;
    if (key.action === 'browser') return false;
    event.preventDefault();
    event.stopPropagation();
    if (key.action === 'send') send(key.data);
    else if (key.action === 'clear') term.clear();
    else if (key.action === 'copy') {
      copySelection(term);
      term.clearSelection();
    } else onAction(key.action, id);
    return false;
  });
  return { info, term, fit, search, element, title: '' };
}

/** Adds the terminal, or takes what has changed. */
function putView(info: TerminalInfo): TerminalView {
  const known = viewOf(info.id);
  if (known) {
    const view = { ...known, info };
    update({ views: state.views.map((item) => (item === known ? view : item)) });
    return view;
  }
  const view = createView(info);
  update({ views: [...state.views, view], activeId: state.activeId ?? info.id });
  return view;
}

function removeView(id: string) {
  const index = state.views.findIndex((view) => view.info.id === id);
  if (index === -1) return;
  const [view] = state.views.slice(index, index + 1);
  const views = state.views.filter((item) => item !== view);
  update({ views, activeId: state.activeId === id ? ((views[index] ?? views[index - 1])?.info.id ?? null) : state.activeId });
  view.element.remove();
  view.term.dispose();
}

/** A shell that ended closes its tab, unless it ended so soon that the user has to see why. */
function onEnded(info: TerminalInfo) {
  // The output of a program is there to be read.
  if (!info.exit || info.task) return;
  if (info.exit.early && info.exit.code !== 0) viewOf(info.id)?.term.write(`\r\n\x1b[2m[The shell ended with code ${info.exit.code}. Press Enter to close.]\x1b[0m\r\n`);
  else void terminalApi.close(info.id).catch(() => undefined);
}

let undrawn = 0;
/** Resolves at once while little waits to be drawn. */
function draw(term: Terminal, data: string): Promise<void> | void {
  undrawn += data.length;
  const drawn = new Promise<void>((resolve) => {
    term.write(data, () => {
      undrawn -= data.length;
      resolve();
    });
  });
  if (undrawn > MAX_UNDRAWN) return drawn;
}

function onEvent(event: TerminalEvent): Promise<void> | void {
  switch (event.type) {
    case 'start': {
      // After a lost connection the service sends everything again.
      for (const view of state.views) {
        if (event.terminals.some(({ id }) => id === view.info.id)) view.term.reset();
        else removeView(view.info.id);
      }
      for (const info of event.terminals) putView(info);
      update({ ready: true });
      return;
    }
    case 'replay': {
      const view = viewOf(event.id);
      if (!view) return;
      replaying.add(event.id);
      view.term.write(event.data, () => {
        replaying.delete(event.id);
        onEnded(view.info);
      });
      return;
    }
    case 'data': {
      const view = viewOf(event.id);
      return view && draw(view.term, event.data);
    }
    case 'terminal': {
      const ended = event.terminal.exit && !viewOf(event.terminal.id)?.info.exit;
      putView(event.terminal);
      if (ended) onEnded(event.terminal);
      return;
    }
    case 'closed':
      removeView(event.id);
  }
}

let following = false;
/** Starts to follow the terminals of the service, for as long as the page is there. */
export function followTerminals() {
  if (following) return;
  following = true;
  void (async () => {
    for (;;) {
      try {
        await terminalApi.events(onEvent);
      } catch {
        // The service is not there, or has started again.
      }
      undrawn = 0;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  })();
}

export async function openTerminal(shell: string, folder: string, size: { cols: number; rows: number }): Promise<void> {
  const info = await terminalApi.open({ ...(shell && { shell }), ...(folder && { folder }), ...size });
  if (!viewOf(info.id)) putView(info);
  update({ activeId: info.id });
}

export const selectTerminal = (id: string) => update({ activeId: id });
