import type { ServerLogLevel, ServerLogLine, ServerLogPage } from '@tiger-developer-platform/contracts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const MAX_LINES = 5000;
const MAX_LINE_LENGTH = 8000;
/** A page of lines; a reader that is behind asks again at once. */
const MAX_PAGE = 5000;
/** The file is moved to server.log.1 when it gets larger. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Of the file, when the app shows what was logged before it was started. */
const TAIL_BYTES = 512 * 1024;
const FLUSH_MS = 250;
const APP_PREFIX = '[app] ';
// Colors and other terminal codes.
// eslint-disable-next-line no-control-regex
const TERMINAL_CODES = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** What a server writes: the latest lines in memory, and a file. */
export class ServerLog {
  private lines: ServerLogLine[] = [];
  private seq = 0;
  private level: ServerLogLevel = 'info';
  private unwritten = '';
  private timer: NodeJS.Timeout | null = null;
  private size = 0;
  readonly file: string;

  constructor(
    private readonly directory: string,
    private readonly levelOf: (line: string) => ServerLogLevel | null,
  ) {
    this.file = path.join(directory, 'server.log');
    for (const line of this.tail()) this.add(line);
  }

  /** A line of the app itself, such as "Starting". */
  app(text: string): void {
    for (const line of text.split('\n')) this.write(APP_PREFIX + line);
  }

  /** Takes the bytes of one output stream; a line can come in pieces. */
  stream(): { push(chunk: Buffer): void; end(): void } {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    return {
      push: (chunk) => {
        const parts = (rest + decoder.write(chunk)).split('\n');
        rest = parts.pop()!;
        for (const part of parts) this.write(part);
        // A line without an end must not grow for ever.
        while (rest.length > MAX_LINE_LENGTH) {
          this.write(rest.slice(0, MAX_LINE_LENGTH));
          rest = rest.slice(MAX_LINE_LENGTH);
        }
      },
      end: () => {
        rest += decoder.end();
        if (rest) this.write(rest);
        rest = '';
      },
    };
  }

  after(seq: number): ServerLogPage {
    // A number from before the service was started again: from the beginning.
    const from = seq > this.seq ? 0 : seq;
    const first = this.lines[0]?.seq ?? this.seq + 1;
    const lines = this.lines.slice(Math.max(0, from + 1 - first), Math.max(0, from + 1 - first) + MAX_PAGE);
    return { lines, next: lines.at(-1)?.seq ?? this.seq };
  }

  /** The latest two errors since the server was started, to tell why it stopped. */
  lastError(): string | null {
    const found: string[] = [];
    for (let i = this.lines.length - 1; i >= 0 && this.lines[i].level !== 'app' && found.length < 2; i--) {
      if (this.lines[i].level !== 'error' || (this.levelOf(this.lines[i].text) !== 'error' && this.lines[i - 1]?.level === 'error')) continue;
      // The line after it often names the exception; the stack trace, which is indented, is left out.
      const after = this.lines[i + 1];
      const more = after?.level === 'error' && this.levelOf(after.text) === null && /^\S/.test(after.text) ? `\n${after.text}` : '';
      found.unshift((this.lines[i].text + more).slice(0, 800));
    }
    return found.join('\n') || null;
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.unwritten) return;
    const text = this.unwritten;
    this.unwritten = '';
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      if (this.size > MAX_FILE_BYTES) {
        fs.rmSync(`${this.file}.1`, { force: true });
        fs.renameSync(this.file, `${this.file}.1`);
        this.size = 0;
      }
      fs.appendFileSync(this.file, text);
      this.size += Buffer.byteLength(text);
    } catch {
      // A full disk or a file that is open elsewhere: the lines in memory are still shown.
    }
  }

  /** Nothing is written to the file any more. */
  close(): void {
    this.unwritten = '';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private write(raw: string): void {
    const line = raw.replace(/\r$/, '').replace(TERMINAL_CODES, '').slice(0, MAX_LINE_LENGTH);
    this.add(line);
    this.unwritten += `${line}\n`;
    this.timer ??= setTimeout(() => this.flush(), FLUSH_MS).unref();
  }

  private add(line: string): void {
    const app = line.startsWith(APP_PREFIX);
    if (!app) this.level = this.levelOf(line) ?? this.level;
    else this.level = 'info';
    this.lines.push({ seq: ++this.seq, level: app ? 'app' : this.level, text: app ? line.slice(APP_PREFIX.length) : line });
    // In steps, as removing from the front moves all the others.
    if (this.lines.length > MAX_LINES * 1.2) this.lines = this.lines.slice(-MAX_LINES);
  }

  private tail(): string[] {
    try {
      this.size = fs.statSync(this.file).size;
      const start = Math.max(0, this.size - TAIL_BYTES);
      const bytes = Buffer.alloc(this.size - start);
      const handle = fs.openSync(this.file, 'r');
      try {
        fs.readSync(handle, bytes, 0, bytes.length, start);
      } finally {
        fs.closeSync(handle);
      }
      const lines = bytes.toString('utf8').split('\n');
      lines.pop();
      // The first one is cut when the file is longer.
      return (start ? lines.slice(1) : lines).slice(-MAX_LINES);
    } catch {
      return [];
    }
  }
}
