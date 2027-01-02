import type { MessagingConnection, MessagingMessage, SendMessagesResult } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { Inbox, MessageSquareText, Send, Users } from '../../core/icons';
import { useItemCollections } from '../../core/hooks/useItemCollections';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import { ENVIRONMENTS } from '../../core/lib/environments';
import { stableComponent } from '../../core/lib/latestCallbacks';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { messagingApi } from './api';
import ComposeView from './components/ComposeView';
import ConnectionDialog from './components/ConnectionDialog';
import DestinationView from './components/DestinationView';
import GroupsView from './components/GroupsView';
import MessagingPanel from './components/MessagingPanel';
import NewTopicDialog from './components/NewTopicDialog';
import { Notice } from './components/ui';
import { draftOf, emptyDraft, inParts, messageToSendBack, toMessage, type MessageDraft } from './lib/draft';
import { countText } from './lib/format';
import { createComposeTab, createDestinationTab, createGroupsTab, isMessagingTab, type ComposeTab, type MessagingTab } from './tabs';
import { useMessagingCatalog } from './useMessagingCatalog';

const DestinationPane = stableComponent(DestinationView);
const GroupsPane = stableComponent(GroupsView);
const ComposePane = stableComponent(ComposeView);

export function useMessagingWorkbench(shell: ShellApi<MessagingTab>): ModuleWorkbench<MessagingTab> {
  const store = shell.tabs;
  const catalog = useMessagingCatalog();
  const connections = catalog.connections ?? [];
  const groups = useItemCollections({ scope: 'messaging', noun: 'connections', items: connections, move: messagingApi.move, reload: catalog.reload });
  /** The open connection dialog; `connection` is null for a new one. */
  const [dialog, setDialog] = useState<{ connection: MessagingConnection | null; collectionId?: string } | null>(null);
  /** Where the open dialog makes a topic; `openIt`: it is shown afterwards. */
  const [newTopic, setNewTopic] = useState<{ connection: MessagingConnection; name: string; openIt: boolean } | null>(null);
  const activeTab = store.tabs.filter(isMessagingTab).find((tab) => tab.id === store.activeTabId) ?? null;
  const connectionOf = (id: string | null) => connections.find((connection) => connection.id === id) ?? null;

  const add = (tab: MessagingTab, after?: string) => {
    store.addTab(tab, { after });
    return tab.id;
  };
  const open = (find: (tab: MessagingTab) => boolean, create: () => MessagingTab) => {
    const existing = store.tabsRef.current.filter(isMessagingTab).find(find);
    if (existing) store.setActiveTabId(existing.id);
    else add(create());
  };
  const openDestination = (connectionId: string, destination: string) =>
    open((tab) => tab.kind === 'messaging:destination' && tab.connectionId === connectionId && tab.destination === destination, () => createDestinationTab(connectionId, destination));
  const openGroups = (connectionId: string) => open((tab) => tab.kind === 'messaging:groups' && tab.connectionId === connectionId, () => createGroupsTab(connectionId));
  const compose = (connectionId: string | null, draft?: MessageDraft, after?: string) => {
    const known = connectionOf(connectionId) ?? (connections.length === 1 ? connections[0] : null);
    return add(createComposeTab(known?.id ?? null, draft), after);
  };

  const removeConnection = async (connection: MessagingConnection) => {
    if (!(await confirmDialog({ message: `Delete the connection "${connection.name}"?\n\nNothing is deleted in the broker.`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await messagingApi.remove(connection.id);
      catalog.forget(connection.id);
    } catch (error) {
      void alertDialog(errorMessage(error, 'The connection could not be deleted.'));
    }
    await catalog.reload();
  };

  const send = async (connection: MessagingConnection, draft: MessageDraft): Promise<SendMessagesResult | null> => {
    const destination = draft.destination.trim();
    if (
      connection.environment === 'production' &&
      !(await confirmDialog({ title: ENVIRONMENTS.production.label, message: `Send the message to "${destination}" in production?\n\nConnection: ${connection.name}. A sent message cannot be taken back.`, confirmLabel: 'Send', danger: true }))
    ) {
      return null;
    }
    return messagingApi.send(connection.id, { destination, messages: [toMessage(draft)] });
  };

  /** Sends messages of an error queue to where they came from. Gives the ids of those that were sent. */
  const sendBack = async (connection: MessagingConnection, source: string, messages: MessagingMessage[]): Promise<string[]> => {
    const byTarget = new Map<string, MessagingMessage[]>();
    // The list has the newest first; they go back in the order they came.
    for (const message of [...messages].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))) {
      const target = message.failure?.destination;
      if (target) byTarget.set(target, [...(byTarget.get(target) ?? []), message]);
    }
    const production = connection.environment === 'production';
    const confirmed = await confirmDialog({
      title: production ? ENVIRONMENTS.production.label : 'Send Back',
      message: `Send ${countText(messages.length)} message${messages.length === 1 ? '' : 's'} back${production ? ' in production' : ''}?\n\n${[...byTarget].map(([target, list]) => `${target}: ${countText(list.length)}`).join('\n')}\n\nThe headers about the error are left out. The message${messages.length === 1 ? ' also stays' : 's also stay'} in "${source}".`,
      confirmLabel: 'Send Back',
      danger: production,
    });
    if (!confirmed) return [];
    const sent: string[] = [];
    try {
      for (const [destination, list] of byTarget) {
        // Lists have only the beginning of long messages.
        const whole: MessagingMessage[] = [];
        for (const message of list) whole.push(message.cut ? await messagingApi.message(connection.id, source, message.id) : message);
        let done = 0;
        for (const part of inParts(whole.map(messageToSendBack))) {
          await messagingApi.send(connection.id, { destination, messages: part });
          sent.push(...list.slice(done, done + part.length).map((message) => message.id));
          done += part.length;
        }
      }
    } catch (error) {
      void alertDialog({ title: 'Send Back', message: `${sent.length ? `${countText(sent.length)} of ${countText(messages.length)} messages were sent.` : 'Nothing was sent.'}\n\n${errorMessage(error, 'The messages could not be sent.')}` });
    }
    return sent;
  };

  return {
    owns: isMessagingTab,
    presentTab: (tab) => {
      const connection = connectionOf(tab.connectionId);
      const info = connection?.environment ? ENVIRONMENTS[connection.environment] : null;
      const shared = { environment: info ? { label: info.label, short: info.short, color: info.color } : null, readOnly: connection?.readOnly ?? false };
      const where = connection?.name ?? 'Deleted connection';
      if (tab.kind === 'messaging:destination') return { ...shared, label: tab.destination, title: `${tab.destination} – ${where}`, tooltip: `${tab.destination}\n${where}`, icon: <MessageSquareText size={14} className="text-violet-400" /> };
      if (tab.kind === 'messaging:groups') return { ...shared, label: 'Consumer Groups', title: `Consumer Groups – ${where}`, tooltip: `Consumer groups\n${where}`, icon: <Users size={14} className="text-violet-400" /> };
      return { ...shared, label: tab.draft.destination ? `Message to ${tab.draft.destination}` : 'New Message', tooltip: connection ? `New message\n${connection.name}` : 'New message', icon: <Send size={13} className="text-violet-400" /> };
    },
    renderTab: (tab) => {
      if (tab.kind === 'messaging:compose') {
        return (
          <ComposePane
            tab={tab}
            connections={connections}
            destinations={(tab.connectionId && catalog.destinations[tab.connectionId]?.items) || null}
            onChange={(patch) => store.updateTab<ComposeTab>(tab.id, patch)}
            onLoadDestinations={(id) => void catalog.load(id)}
            onSend={send}
            onOpenDestination={openDestination}
            onNewDestination={(connection, name) => setNewTopic({ connection, name, openIt: false })}
          />
        );
      }
      const connection = connectionOf(tab.connectionId);
      if (!connection) return <Notice loading={!catalog.connections && !catalog.error} error={catalog.error !== null}>{catalog.connections ? 'The connection of this tab was deleted.' : (catalog.error ?? 'Loading…')}</Notice>;
      if (tab.kind === 'messaging:groups') return <GroupsPane connection={connection} onOpenDestination={(name) => openDestination(connection.id, name)} />;
      return (
        <DestinationPane
          connection={connection}
          destination={tab.destination}
          onCompose={() => void compose(connection.id, emptyDraft(tab.destination), tab.id)}
          onEdit={(message) =>
            void (async () => {
              try {
                const whole = message.cut ? await messagingApi.message(connection.id, tab.destination, message.id) : message;
                compose(connection.id, draftOf(whole, message.failure?.destination ?? tab.destination, true), tab.id);
              } catch (error) {
                void alertDialog(errorMessage(error, 'The message could not be loaded.'));
              }
            })()
          }
          onSendBack={(messages) => sendBack(connection, tab.destination, messages)}
        />
      );
    },
    newTab: (beside) => compose(beside?.connectionId ?? null, beside?.kind === 'messaging:destination' ? emptyDraft(beside.destination) : undefined, beside?.id),
    menus: {
      file: [
        { label: 'New Message', onSelect: () => void compose(activeTab?.connectionId ?? null) },
        { label: 'New Messaging Connection…', onSelect: () => setDialog({ connection: null }) },
        { label: 'New Messaging Collection…', onSelect: groups.onNew },
      ],
    },
    sidebar: {
      label: 'Messaging',
      icon: <Inbox size={19} />,
      content: (
        <MessagingPanel
          catalog={catalog}
          groups={groups}
          active={activeTab && { connectionId: activeTab.connectionId, destination: activeTab.kind === 'messaging:destination' ? activeTab.destination : null, groups: activeTab.kind === 'messaging:groups' }}
          onNewConnection={(collectionId) => setDialog({ connection: null, collectionId })}
          onEditConnection={(connection) => setDialog({ connection })}
          onRemoveConnection={(connection) => void removeConnection(connection)}
          onOpenDestination={openDestination}
          onOpenGroups={openGroups}
          onNewDestination={(connection) => setNewTopic({ connection, name: '', openIt: true })}
          onCompose={(connectionId, destination) => void compose(connectionId, destination ? emptyDraft(destination) : undefined)}
        />
      ),
    },
    overlays: groups.dialog ?? (newTopic ? (
      <NewTopicDialog
        connection={newTopic.connection}
        name={newTopic.name}
        onClose={() => setNewTopic(null)}
        onCreate={async (payload) => {
          const { connection, openIt } = newTopic;
          await messagingApi.createDestination(connection.id, payload);
          setNewTopic(null);
          void catalog.load(connection.id);
          if (openIt) openDestination(connection.id, payload.name);
        }}
      />
    ) : dialog && (
      <ConnectionDialog
        connection={dialog.connection}
        collections={groups.collections}
        collectionId={dialog.collectionId ?? null}
        onClose={() => setDialog(null)}
        onSaved={(connection) => {
          setDialog(null);
          // What was read with the old settings may not be true any more.
          catalog.forget(connection.id);
          void catalog.reload();
        }}
      />
    )),
    searchPlaceholder: 'Search messaging',
  };
}
