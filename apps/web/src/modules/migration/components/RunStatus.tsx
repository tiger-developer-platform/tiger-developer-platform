import type { MigrationRunStatus, MigrationTableStatus } from '@tiger-developer-platform/contracts';

const STATUS: Record<MigrationRunStatus | MigrationTableStatus, [string, string]> = {
  running: ['Running', 'text-blue-400'],
  stopping: ['Stopping…', 'text-amber-400'],
  waiting: ['Waiting', 'text-gray-500'],
  preparing: ['Preparing', 'text-blue-400'],
  copying: ['Copying', 'text-blue-400'],
  finishing: ['Indexes and count', 'text-blue-400'],
  done: ['Done', 'text-emerald-400'],
  failed: ['Failed', 'text-red-400'],
  stopped: ['Stopped', 'text-amber-400'],
};

export function RunStatus({ status, updating }: { status: MigrationRunStatus | MigrationTableStatus; /** For a table that is updated, not copied. */ updating?: boolean }) {
  const [name, color] = STATUS[status];
  const label = !updating ? name : status === 'copying' ? 'Updating' : status === 'finishing' ? 'Cleaning up' : name;
  return <span className={`shrink-0 text-[11px] font-medium ${color}`}>{label}</span>;
}
