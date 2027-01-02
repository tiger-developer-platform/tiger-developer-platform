import type { ManagedServer } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { Server } from '../../core/icons';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import { stableComponent } from '../../core/lib/latestCallbacks';
import type { MenuEntry } from '../../core/lib/menu';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { serversApi } from './api';
import NewServerDialog from './components/NewServerDialog';
import OverviewView from './components/OverviewView';
import ServersPanel from './components/ServersPanel';
import ServerView from './components/ServerView';
import { Notice, ProductIcon, StateDot, type ServerActions } from './components/ui';
import { canStart, canStop } from './lib/servers';
import { createOverviewTab, createServerTab, isServersTab, type ServersTab } from './tabs';
import { useServersCatalog } from './useServersCatalog';

const ServerPane = stableComponent(ServerView);
const OverviewPane = stableComponent(OverviewView);

export function useServersWorkbench(shell: ShellApi<ServersTab>): ModuleWorkbench<ServersTab> {
  const store = shell.tabs;
  const catalog = useServersCatalog();
  const { servers, products, error } = catalog;
  /** The open dialog, with the server that is chosen at first. */
  const [dialog, setDialog] = useState<{ product: string | null } | null>(null);
  const activeTab = store.tabs.filter(isServersTab).find((tab) => tab.id === store.activeTabId) ?? null;

  const open = (find: (tab: ServersTab) => boolean, create: () => ServersTab) => {
    const existing = store.tabsRef.current.filter(isServersTab).find(find);
    if (existing) store.setActiveTabId(existing.id);
    else store.addTab(create());
  };
  const openServer = (id: string) => open((tab) => tab.kind === 'servers:server' && tab.serverId === id, () => createServerTab(id));
  const openOverview = () => open((tab) => tab.kind === 'servers:overview', createOverviewTab);

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    const done = action();
    // Shows "Stopping" while it lasts.
    void catalog.reload();
    try {
      await done;
    } catch (failure) {
      void alertDialog(errorMessage(failure, fallback));
    }
    await catalog.reload();
  };
  const actions: ServerActions = {
    onStart: (server) => void run(() => serversApi.start(server.id), 'The server could not be started.'),
    onStop: (server) => void run(() => serversApi.stop(server.id), 'The server could not be stopped.'),
    onRestart: (server) => void run(() => serversApi.restart(server.id), 'The server could not be restarted.'),
  };
  const remove = async (server: ManagedServer) => {
    const shared = servers?.some((other) => other.id !== server.id && other.product === server.product && other.version === server.version);
    const files = server.version && !shared ? `\n\nThe program files of version ${server.version} are deleted too, as no other server uses them.` : '';
    if (!(await confirmDialog({ title: 'Delete Server', message: `Delete "${server.name}" with all its data?\n\nThis cannot be undone.${files}`, confirmLabel: 'Delete', danger: true }))) return;
    await run(() => serversApi.remove(server.id), 'The server could not be deleted.');
  };
  const reveal = window.desktopAPI?.files?.reveal;
  const openFolder = reveal ? (server: ManagedServer) => void reveal(server.directory) : null;
  const menuOf = (server: ManagedServer): MenuEntry[] => [
    { label: 'Open', onSelect: () => openServer(server.id) },
    { separator: true },
    { label: 'Start', disabled: !canStart(server), onSelect: () => actions.onStart(server) },
    { label: 'Stop', disabled: !canStop(server), onSelect: () => actions.onStop(server) },
    { label: 'Restart', disabled: server.state !== 'running', onSelect: () => actions.onRestart(server) },
    { separator: true },
    ...server.connection.map(({ label, value }): MenuEntry => ({ label: `Copy ${label}`, onSelect: () => void navigator.clipboard.writeText(value) })),
    ...(openFolder ? [{ label: 'Open Folder', onSelect: () => openFolder(server) }] : []),
    { separator: true },
    { label: 'Delete…', onSelect: () => void remove(server) },
  ];

  return {
    owns: isServersTab,
    presentTab: (tab) => {
      if (tab.kind === 'servers:overview') return { label: 'Servers', tooltip: 'Servers on this computer', icon: <Server size={14} className="text-emerald-400" /> };
      const server = servers?.find((item) => item.id === tab.serverId);
      if (!server) return { label: servers ? 'Deleted server' : 'Server', tooltip: 'Server', icon: <Server size={14} /> };
      return { label: server.name, tooltip: `${server.name}\nlocalhost:${server.port}`, icon: <ProductIcon product={server.product} size={14} />, markers: <StateDot state={server.state} /> };
    },
    renderTab: (tab) => {
      const visible = shell.visibleTabIds.has(tab.id);
      if (tab.kind === 'servers:overview') return <OverviewPane servers={servers} products={products} error={error} visible={visible} watch={catalog.watch} onOpen={(server) => openServer(server.id)} onNew={(product) => setDialog({ product })} {...actions} />;
      const server = servers?.find((item) => item.id === tab.serverId);
      if (!server) return <Notice loading={!servers && !error} error={error !== null}>{servers ? 'The server of this tab was deleted.' : (error ?? 'Loading…')}</Notice>;
      return (
        <ServerPane
          server={server}
          product={products?.find((product) => product.id === server.product) ?? null}
          visible={visible}
          watch={catalog.watch}
          onSaved={() => void catalog.reload()}
          onOpenFolder={openFolder}
          onRemove={(item) => void remove(item)}
          {...actions}
        />
      );
    },
    newTab: (beside) => {
      const tab = createOverviewTab();
      store.addTab(tab, { after: beside?.id });
      return tab.id;
    },
    menus: {
      file: [
        { label: 'New Server…', onSelect: () => setDialog({ product: null }) },
        { label: 'Servers Overview', onSelect: openOverview },
      ],
    },
    sidebar: {
      label: 'Servers',
      icon: <Server size={19} />,
      content: <ServersPanel catalog={catalog} activeId={activeTab?.kind === 'servers:server' ? activeTab.serverId : null} menuOf={menuOf} onOpen={(server) => openServer(server.id)} onOverview={openOverview} onNew={() => setDialog({ product: null })} {...actions} />,
    },
    overlays: dialog && (
      <NewServerDialog
        product={dialog.product}
        servers={servers ?? []}
        onClose={() => setDialog(null)}
        onCreated={(server) => {
          setDialog(null);
          void catalog.reload().then(() => openServer(server.id));
        }}
      />
    ),
    searchPlaceholder: 'Search servers',
  };
}
