import type { MigrationRunSummary } from '@tiger-developer-platform/contracts';

export interface HistoryFilter {
  text: string;
  kind: 'all' | MigrationRunSummary['kind'];
  status: 'all' | 'done' | 'problem' | 'running';
}

/** Runs of a filter. Every word has to be in the name, a connection or the error. */
export function filterRuns(runs: MigrationRunSummary[], { text, kind, status }: HistoryFilter): MigrationRunSummary[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return runs.filter((run) => {
    const going = run.status === 'running' || run.status === 'stopping';
    if (kind !== 'all' && run.kind !== kind) return false;
    if (status === 'running' && !going) return false;
    if (status === 'done' && run.status !== 'done') return false;
    if (status === 'problem' && (going || (run.status === 'done' && run.rejected === 0))) return false;
    const searched = `${run.name} ${run.sourceName} ${run.targetName} ${run.problem ?? ''}`.toLowerCase();
    return words.every((word) => searched.includes(word));
  });
}

export const speedOf = (run: Pick<MigrationRunSummary, 'rows' | 'activeMs'>): number | null => (run.activeMs >= 1000 && run.rows > 0 ? Math.round((run.rows / run.activeMs) * 1000) : null);

export function totalsOf(runs: MigrationRunSummary[]): { rows: number; activeMs: number; rejected: number } {
  return runs.reduce((sum, run) => ({ rows: sum.rows + run.rows, activeMs: sum.activeMs + run.activeMs, rejected: sum.rejected + run.rejected }), { rows: 0, activeMs: 0, rejected: 0 });
}
