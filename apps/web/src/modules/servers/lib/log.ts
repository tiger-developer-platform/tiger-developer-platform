import type { ServerLogLine, ServerLogPage } from '@tiger-developer-platform/contracts';

/** As many as the service keeps. */
export const MAX_LINES = 5000;

export type LogFilter = 'all' | 'warnings' | 'errors';

export interface LogState {
  lines: ServerLogLine[];
  next: number;
}

export const EMPTY_LOG: LogState = { lines: [], next: 0 };

/** Adds what came since. Lower numbers than before mean that the service was started again: it begins anew. */
export function addPage(log: LogState, page: ServerLogPage): LogState {
  if (!page.lines.length && page.next === log.next) return log;
  const anew = page.next < log.next || (page.lines.length > 0 && page.lines[0].seq <= log.next);
  const lines = anew ? page.lines : [...log.lines, ...page.lines];
  return { lines: lines.length > MAX_LINES ? lines.slice(-MAX_LINES) : lines, next: page.next };
}

export function filterLines(lines: ServerLogLine[], filter: LogFilter, text: string, clearedAt: number): ServerLogLine[] {
  const needle = text.trim().toLowerCase();
  if (filter === 'all' && !needle && !clearedAt) return lines;
  return lines.filter(
    (line) => line.seq > clearedAt && (filter === 'all' || line.level === 'error' || (filter === 'warnings' && line.level === 'warning')) && (!needle || line.text.toLowerCase().includes(needle)),
  );
}
