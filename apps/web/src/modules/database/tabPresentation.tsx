import TabIcon from './components/TabIcon';
import type { ConnectionSafety } from '../../core/lib/environments';
import type { TabPresentation } from '../../core/workbench/types';
import { filterSummary } from './lib/foreignKeys';
import { hasPendingTransaction, isDirty, type WorkspaceTab } from './tabs';

/** Name shown on a tab: query tabs have their own title; the others show the object they open. */
function tabLabel(tab: WorkspaceTab) {
  if (tab.kind === 'query') return tab.title;
  if (tab.kind === 'er') return `ER · ${tab.schema}`;
  if (tab.kind === 'activity') return 'Activity';
  if (tab.kind === 'compare') {
    return tab.source?.schema && tab.target?.schema
      ? `${tab.source.schema} ⇄ ${tab.target.schema}`
      : 'Compare Schemas';
  }
  if (tab.kind === 'migration') {
    return tab.source?.schema && tab.target?.schema ? `${tab.source.schema} → ${tab.target.schema}` : 'Data Migration';
  }
  if (tab.filters?.length) {
    const summary = filterSummary(tab.filters);
    return `${tab.table} · ${summary.length > 24 ? `${summary.slice(0, 23)}…` : summary}`;
  }
  return tab.table;
}

/** Window title while the tab is active. */
function tabTitle(tab: WorkspaceTab) {
  switch (tab.kind) {
    case 'query':
      return tab.title;
    case 'er':
      return `ER · ${tab.schema}`;
    case 'compare':
      return 'Compare Schemas';
    case 'migration':
      return 'Data Migration';
    case 'activity':
      return 'Activity Monitor';
    default:
      return tab.table;
  }
}

function tabTooltip(tab: WorkspaceTab) {
  switch (tab.kind) {
    case 'table':
      return `${tab.schema}.${tab.table}${tab.filters?.length ? ` where ${filterSummary(tab.filters)}` : ''}`;
    case 'er':
      return `ER diagram: ${tab.schema}`;
    case 'compare':
      return 'Compare schemas (colored by the target connection)';
    case 'migration':
      return 'Data migration (colored by the target connection)';
    case 'activity':
      return 'Activity Monitor: sessions, running queries and locks';
    default:
      return tab.filePath ?? (tab.savedQueryId ? `${tab.title} (saved query)` : tab.title);
  }
}

export function presentDatabaseTab(tab: WorkspaceTab, safety: ConnectionSafety): TabPresentation {
  const pending = hasPendingTransaction(tab);
  const dirty = tab.kind === 'query' && isDirty(tab);
  return {
    label: tabLabel(tab),
    title: tabTitle(tab),
    tooltip: tabTooltip(tab),
    icon: <TabIcon tab={tab} />,
    renamable: tab.kind === 'query',
    environment: safety.info ? { label: safety.info.label, short: safety.info.short, color: safety.info.color } : null,
    readOnly: safety.readOnly,
    markers:
      pending || dirty ? (
        <>
          {pending && (
            <span
              className="rounded bg-amber-500/15 px-1 text-[9px] font-semibold leading-4 text-amber-400"
              title="Uncommitted transaction"
            >
              TX
            </span>
          )}
          {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="Unsaved changes" />}
        </>
      ) : null,
  };
}
