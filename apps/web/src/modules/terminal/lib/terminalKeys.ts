export type TerminalKey =
  /** Something the panel does itself. */
  | { action: 'find' | 'clear' | 'close' | 'copy' }
  /** Left to the browser, which pastes. */
  | { action: 'browser' }
  /** Sent to the shell in place of what the key would send. */
  | { action: 'send'; data: string };

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;

/** What a key does in the terminal; null: what it does in every terminal. */
export function terminalKey(event: Key, isMac: boolean, hasSelection: boolean): TerminalKey | null {
  const { ctrlKey, metaKey, shiftKey, altKey } = event;
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1];
  if (isMac) {
    if (metaKey && !ctrlKey && !altKey && !shiftKey) {
      if (letter === 'F') return { action: 'find' };
      if (letter === 'K') return { action: 'clear' };
      if (letter === 'W') return { action: 'close' };
      // Start and end of the line, and delete to its start, as in text fields.
      if (event.key === 'ArrowLeft') return { action: 'send', data: '\x01' };
      if (event.key === 'ArrowRight') return { action: 'send', data: '\x05' };
      if (event.key === 'Backspace') return { action: 'send', data: '\x15' };
    }
    if (altKey && !metaKey && !ctrlKey && !shiftKey) {
      if (event.key === 'ArrowLeft') return { action: 'send', data: '\x1bb' };
      if (event.key === 'ArrowRight') return { action: 'send', data: '\x1bf' };
    }
    return null;
  }
  if (!ctrlKey || metaKey || altKey) return null;
  if (letter === 'F') return { action: 'find' };
  if (letter === 'V') return { action: 'browser' };
  // Without a selection, Ctrl+C stops the program.
  if (letter === 'C' && (shiftKey || hasSelection)) return { action: 'copy' };
  return null;
}
