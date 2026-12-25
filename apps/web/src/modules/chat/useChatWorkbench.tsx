import type { AiChat } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useState } from 'react';

import { useChatLink } from '../../core/ai/chatLink';
import { errorMessage } from '../../core/api/client';
import { MessageSquareText, Sparkles } from '../../core/icons';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { chatApi } from './api';
import ChatPanel, { type ChatActions } from './components/ChatPanel';
import LazyChatView from './components/LazyChatView';
import { deleteChat, isAnswering, renameChat, watchChatList } from './lib/openChats';
import { createChatTab, EMPTY_DRAFT, isChatTab, NEW_CHAT, type ChatTab } from './tabs';

/** The saved chats, loaded from the service and kept up to date. */
function useChatList() {
  const [chats, setChats] = useState<AiChat[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      chatApi.list().then(
        (loaded) => {
          setChats(loaded);
          setError(null);
        },
        (failure: unknown) => setError(errorMessage(failure, 'The chats could not be loaded.')),
      ),
    [],
  );
  useEffect(() => {
    void reload();
    return watchChatList(() => void reload());
  }, [reload]);
  return { chats, error, reload };
}

export function useChatWorkbench(shell: ShellApi<ChatTab>): ModuleWorkbench<ChatTab> {
  const store = shell.tabs;
  const { chats, error, reload } = useChatList();
  const chatOf = (tab: ChatTab) => chats?.find((chat) => chat.id === tab.chatId) ?? null;
  const titleOf = (tab: ChatTab) => chatOf(tab)?.title || tab.title || NEW_CHAT;
  const activeTab = store.tabs.find((tab): tab is ChatTab => tab.id === store.activeTabId && isChatTab(tab)) ?? null;

  const create = (after?: string) => {
    const tab = createChatTab();
    store.addTab(tab, { after });
    return tab.id;
  };
  const attempt = (change: Promise<unknown>, failed: string) => void change.catch((failure: unknown) => alertDialog(errorMessage(failure, failed)));
  const rename = (chatId: string, title: string) => attempt(renameChat(chatId, title), 'The name could not be changed.');

  useChatLink({
    attach: (attachment, prompt) => {
      const visible = store.tabsRef.current.find((tab) => isChatTab(tab) && shell.visibleTabIds.has(tab.id));
      // A prompt does not go into a message that is being written.
      if (!visible || !isChatTab(visible) || (prompt && (visible.draft.text.trim() || visible.draft.replaceFrom))) {
        store.addTab(createChatTab({ draft: { ...EMPTY_DRAFT, text: prompt ?? '', attachments: [attachment] } }));
        return;
      }
      const { draft } = visible;
      store.updateTab<ChatTab>(visible.id, { draft: { ...draft, text: prompt ?? draft.text, attachments: [...draft.attachments, attachment] } });
      store.setActiveTabId(visible.id);
    },
  });

  const actions: ChatActions = {
    open: (chat) => {
      const open = store.tabsRef.current.find((tab) => isChatTab(tab) && tab.chatId === chat.id);
      if (open) store.setActiveTabId(open.id);
      else store.addTab(createChatTab({ chatId: chat.id, title: chat.title, saved: true }));
    },
    create: () => void create(),
    rename: (chat, title) => rename(chat.id, title),
    remove: async (chat) => {
      if (!(await confirmDialog({ message: `Delete "${chat.title}"? This cannot be undone.`, confirmLabel: 'Delete', danger: true }))) return;
      try {
        await deleteChat(chat.id);
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The chat could not be deleted.'));
        return;
      }
      for (const tab of store.tabsRef.current) if (isChatTab(tab) && tab.chatId === chat.id) store.closeTab(tab.id);
    },
    reload: () => void reload(),
  };

  return {
    owns: isChatTab,
    presentTab: (tab) => {
      const title = titleOf(tab);
      return { label: title, title, tooltip: title, icon: <MessageSquareText size={13} className="text-blue-400" />, renamable: tab.saved };
    },
    renderTab: (tab) => (
      <LazyChatView key={tab.chatId} tab={tab} chat={chatOf(tab)} onChange={(change) => store.updateTab<ChatTab>(tab.id, change)} onOpenSettings={() => shell.openSettings('ai')} onOpenMcpSettings={() => shell.openSettings('mcp')} />
    ),
    tabMenu: (tab) => {
      const chat = chatOf(tab);
      return chat ? [{ label: 'Delete Chat…', onSelect: () => actions.remove(chat) }, { separator: true }] : [];
    },
    // An answer goes on without its tab; only an unsent message would be lost.
    canCloseTab: async ({ draft, chatId }) =>
      isAnswering(chatId) || !draft.text.trim() || confirmDialog({ message: 'Close the chat and lose the message you have not sent?', confirmLabel: 'Close', danger: true }),
    renameTab: (tab, title) => rename(tab.chatId, title),
    newTab: (beside) => create(beside?.id),
    menus: { file: [{ label: 'New Chat', onSelect: () => void create() }] },
    sidebar: {
      label: 'AI Chat',
      icon: <Sparkles size={19} />,
      content: <ChatPanel chats={chats} error={error} activeChatId={activeTab?.chatId ?? null} actions={actions} />,
    },
    searchPlaceholder: 'Search chats',
  };
}
