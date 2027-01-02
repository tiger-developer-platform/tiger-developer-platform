import type { ManagedServer, ServerProduct, ServerProgress, ServerSettingField, ServerSettings, ServerState } from '@tiger-developer-platform/contracts';

export const STATES: Record<ServerState, { label: string; dot: string; text: string }> = {
  running: { label: 'Running', dot: 'bg-emerald-500', text: 'text-emerald-400' },
  starting: { label: 'Starting', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-400' },
  installing: { label: 'Installing', dot: 'bg-sky-400 animate-pulse', text: 'text-sky-400' },
  stopping: { label: 'Stopping', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-400' },
  failed: { label: 'Failed', dot: 'bg-red-500', text: 'text-red-400' },
  stopped: { label: 'Stopped', dot: 'bg-gray-500', text: 'text-(--c-858d9b)' },
};

export const canStart = ({ state }: ManagedServer) => state === 'stopped' || state === 'failed';
export const canStop = ({ state }: ManagedServer) => state === 'running' || state === 'starting' || state === 'installing';

export function megabytes(bytes: number): string {
  const size = bytes / 1024 / 1024;
  return size >= 1024 ? `${(size / 1024).toFixed(1)} GB` : `${size < 10 ? size.toFixed(1) : Math.round(size)} MB`;
}

/** "3 min", "2 h 5 min", "4 d 3 h". */
export function duration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
}

/** What is being done, and how much of it is done (0–1) when that is known. */
export function progressOf({ step, done, total }: ServerProgress): { text: string; part: number | null } {
  if (step === 'unpack') return { text: 'Unpacking', part: null };
  if (step === 'prepare') return { text: 'Preparing', part: null };
  if (!done && !total) return { text: 'Connecting', part: null };
  return total ? { text: `Downloading: ${megabytes(done)} of ${megabytes(total)}`, part: Math.min(1, done / total) } : { text: `Downloading: ${megabytes(done)}`, part: null };
}

export const defaultsOf = (fields: ServerSettingField[]): ServerSettings => Object.fromEntries(fields.map((field) => [field.name, field.kind === 'secret' ? '' : field.default]));

/** A name that no other server has: "Kafka 4.2.0", "Kafka 4.2.0 (2)". */
export function suggestName(product: ServerProduct, version: string, servers: ManagedServer[]): string {
  const base = [product.name.replace(/^Apache /, ''), version].filter(Boolean).join(' ');
  const taken = new Set(servers.map((server) => server.name.toLowerCase()));
  for (let number = 1; ; number++) {
    const name = number === 1 ? base : `${base} (${number})`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}
