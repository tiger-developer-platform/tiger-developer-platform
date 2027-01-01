import { useMemo } from 'react';
import type { ConnectionProfile, SavedQuery } from '@tiger-developer-platform/contracts';

import { connectionSafety } from '../../../core/lib/environments';
import type { PaletteCommand, QuickOpenState } from '../../../core/workbench/types';
import type { useCompletion } from '../hooks/useCompletion';
import type { ExplorerState } from '../hooks/useExplorer';
import { connectionMonogram } from '../lib/connectionDisplay';
import { databases, isMongo } from '../lib/databases';
import { buildQuickOpenIndex, type QuickOpenItem } from '../lib/quickOpen';
import { programTabName, type WorkspaceTab } from '../tabs';
import QuickOpen, { type QuickOpenAction } from './QuickOpen';

interface DatabaseQuickOpenProps {
  state: QuickOpenState;
  commands: PaletteCommand[];
  connections: ConnectionProfile[];
  completion: ReturnType<typeof useCompletion>['completion'];
  completionPending: ReadonlySet<string>;
  explorer: ExplorerState;
  tabs: WorkspaceTab[];
  saved: SavedQuery[];
  recent: string[];
  indexedConnectionIds: string[];
  activeConnectionId: string | null;
  onAction: (item: QuickOpenItem, action: QuickOpenAction) => void;
  onClose: () => void;
}

/** Quick Open over the connected databases' objects, the tabs, saved queries and commands. */
export default function DatabaseQuickOpen({
  state,
  commands,
  connections,
  completion,
  completionPending,
  explorer,
  tabs,
  saved,
  recent,
  indexedConnectionIds,
  activeConnectionId,
  onAction,
  onClose,
}: DatabaseQuickOpenProps) {
  const items = useMemo(() => {
    const indexed = new Set(indexedConnectionIds);
    return buildQuickOpenIndex({
      connections: connections.map((connection) => ({ id: connection.id, name: connection.name })),
      completion: Object.fromEntries(Object.entries(completion).filter(([id]) => indexed.has(id))),
      schemas: explorer.schemas,
      tables: explorer.tables,
      routines: explorer.routines,
      objects: explorer.objects,
      tabs: tabs.map((tab) => ({
        id: tab.id,
        label:
          tab.kind === 'query'
            ? tab.title
            : tab.kind === 'table'
              ? `${tab.schema}.${tab.table}`
              : tab.kind === 'er'
                ? `ER · ${tab.schema}`
                : tab.kind === 'activity'
                  ? 'Activity Monitor'
                  : tab.kind === 'program'
                    ? `Call ${programTabName(tab) ?? 'Program'}`
                    : 'Compare Schemas',
        kind: tab.kind,
        connectionId: tab.connectionId,
        detail: tab.kind === 'query' ? (tab.filePath ?? undefined) : undefined,
      })),
      saved,
      commands,
    });
    // The commands are rebuilt on every render; they only need to be current when the palette opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indexedConnectionIds, completion, connections, explorer.schemas, explorer.tables, explorer.routines, explorer.objects, tabs, saved]);

  const connectionById = (id: string | null) =>
    id ? connections.find((connection) => connection.id === id) : undefined;

  return (
    <QuickOpen
      key={`${state.query}|${state.scope ?? ''}`}
      items={items}
      initialQuery={state.query}
      scope={(() => {
        const target = connectionById(state.scope ?? null);
        return target
          ? {
              connectionId: target.id,
              name: target.name,
              monogram: connectionMonogram(target.type),
              color: databases[target.type]?.color ?? 'text-gray-400',
            }
          : null;
      })()}
      recent={recent}
      activeConnectionId={activeConnectionId}
      columnsOf={(connectionId, schema, table) => completion[connectionId]?.schemas[schema]?.[table] ?? null}
      badgeOf={(connectionId) => {
        const info = connectionSafety(connectionById(connectionId)).info;
        return info ? { label: info.short, color: info.color } : null;
      }}
      isActionAvailable={(item, action) => {
        const mongo = isMongo(connectionById(item.connectionId)?.type);
        if (mongo && action === 'query') return item.kind === 'table' || item.kind === 'view';
        if (mongo && action === 'er') return false;
        return true;
      }}
      indexing={indexedConnectionIds.some((id) => completionPending.has(id))}
      notIndexed={connections
        .filter((connection) => !indexedConnectionIds.includes(connection.id))
        .map((connection) => connection.name)}
      onAction={onAction}
      onClose={onClose}
    />
  );
}
