import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';

/** One server: its state, log and settings. */
export interface ServerTab extends BaseTab {
  kind: 'servers:server';
  serverId: string;
}

/** All servers, and what can be installed. */
export interface OverviewTab extends BaseTab {
  kind: 'servers:overview';
}

export type ServersTab = ServerTab | OverviewTab;

export const isServersTab = (tab: BaseTab): tab is ServersTab => tab.kind === 'servers:server' || tab.kind === 'servers:overview';

export const createServerTab = (serverId: string): ServerTab => ({ kind: 'servers:server', id: crypto.randomUUID(), serverId });
export const createOverviewTab = (): OverviewTab => ({ kind: 'servers:overview', id: crypto.randomUUID() });

export const serversTabKinds: Array<TabKindDefinition<ServersTab>> = [
  {
    kind: 'servers:server',
    serialize: (tab) => ({ ...tab }),
    revive: (stored) => (typeof stored.serverId === 'string' ? (stored as unknown as ServerTab) : null),
  },
  {
    kind: 'servers:overview',
    serialize: (tab) => ({ ...tab }),
    revive: (stored) => stored as unknown as OverviewTab,
    isBlank: () => true,
  },
];
