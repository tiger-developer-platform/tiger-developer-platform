import type { HttpMethod } from '@tiger-developer-platform/contracts';
import type { ScriptLogLevel } from '@tiger-developer-platform/http-engine/script';

/** Text color of each method (badges, the method picker, history). */
export const METHOD_COLORS: Record<HttpMethod, string> = {
  GET: 'text-emerald-400',
  POST: 'text-amber-400',
  PUT: 'text-sky-400',
  PATCH: 'text-violet-400',
  DELETE: 'text-red-400',
  HEAD: 'text-gray-400',
  OPTIONS: 'text-pink-400',
};

/** Short label for narrow places (tabs, history). */
export const methodShort = (method: HttpMethod) => (method === 'DELETE' ? 'DEL' : method === 'OPTIONS' ? 'OPT' : method);

/** Color of a response status. */
export function statusColor(status: number | null): string {
  if (status === null) return 'text-red-400';
  if (status < 300) return 'text-emerald-400';
  if (status < 400) return 'text-sky-400';
  if (status < 500) return 'text-amber-400';
  return 'text-red-400';
}

/** Text colors of script console lines. */
export const LOG_COLORS: Record<ScriptLogLevel, string> = {
  log: 'text-(--c-aab1bd)',
  info: 'text-sky-300',
  debug: 'text-(--c-858d9b)',
  warn: 'text-amber-300',
  error: 'text-red-300',
};
