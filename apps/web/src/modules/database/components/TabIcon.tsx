import { Activity, ArrowLeftRight, Cpu, FileCode2, Loader2, Network, Table2 } from '../../../core/icons';
import type { WorkspaceTab } from '../tabs';

/** Icon of a database tab in the tab strip. */
export default function TabIcon({ tab }: { tab: WorkspaceTab }) {
  switch (tab.kind) {
    case 'query':
      return tab.running ? (
        <Loader2 size={14} className="animate-spin text-blue-400" />
      ) : (
        // `group-aria-selected`: brighter on the active tab.
        <FileCode2
          size={14}
          className={tab.filePath ? 'text-emerald-400' : 'text-gray-500 group-aria-selected:text-blue-400'}
        />
      );
    case 'er':
      return <Network size={14} className="text-emerald-400" />;
    case 'compare':
      return <ArrowLeftRight size={14} className="text-amber-400" />;
    case 'activity':
      return <Activity size={14} className="text-sky-400" />;
    case 'program':
      return tab.callId ? <Loader2 size={14} className="animate-spin text-blue-400" /> : <Cpu size={14} className="text-orange-400" />;
    default:
      return <Table2 size={14} className={tab.tableType === 'view' ? 'text-purple-400' : 'text-sky-400'} />;
  }
}

/** How a database tab looks in the tab bar and the title bar. */
