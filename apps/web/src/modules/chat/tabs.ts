import type { AiChatAttachment } from '@tiger-developer-platform/contracts';
import { newId } from '@tiger-developer-platform/http-engine/request';

import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import type { ChatModel } from './lib/models';
import { isAnswering } from './lib/openChats';

export const CHAT_KIND = 'chat:chat';
export const NEW_CHAT = 'New Chat';

/** The message being written. */
export interface ChatDraft {
  text: string;
  attachments: AiChatAttachment[];
  /** An earlier question that is asked again, with everything after it replaced. */
  replaceFrom: string | null;
}

export const EMPTY_DRAFT: ChatDraft = { text: '', attachments: [], replaceFrom: null };

/** A tab showing a chat; its messages are kept by the service, only the draft with the tab. */
export interface ChatTab extends BaseTab {
  kind: typeof CHAT_KIND;
  chatId: string;
  /** Last known title, shown until the chats are loaded. */
  title: string;
  /** The service has the chat: a question was sent. */
  saved: boolean;
  draft: ChatDraft;
  /** Chosen for the next question; null: the last one used. */
  model: ChatModel | null;
  /** MCP servers whose tools this chat does not use. */
  mcpOff: string[];
  /** Folder on this computer the model may work in, with commands and files; null: it may not. */
  folder: string | null;
}

export const isChatTab = (tab: BaseTab): tab is ChatTab => tab.kind === CHAT_KIND;

export const createChatTab = (patch: Partial<ChatTab> = {}): ChatTab => ({
  id: newId(),
  chatId: newId(),
  title: '',
  saved: false,
  draft: EMPTY_DRAFT,
  model: null,
  mcpOff: [],
  folder: null,
  ...patch,
  kind: CHAT_KIND,
});

const text = (value: unknown) => (typeof value === 'string' ? value : '');

function reviveDraft(stored: unknown): ChatDraft {
  const draft = (stored ?? {}) as Partial<ChatDraft>;
  return {
    text: text(draft.text),
    attachments: Array.isArray(draft.attachments) ? draft.attachments.filter((item) => typeof item?.text === 'string' && typeof item.title === 'string') : [],
    replaceFrom: text(draft.replaceFrom) || null,
  };
}

const chatKind: TabKindDefinition<ChatTab> = {
  kind: CHAT_KIND,
  serialize: ({ kind, id, chatId, title, saved, draft, model, mcpOff, folder, pinned }) => ({
    kind,
    id,
    chatId,
    title,
    saved,
    // Images would fill the storage all tabs share.
    draft: { ...draft, attachments: draft.attachments.filter((item) => item.kind !== 'image') },
    model,
    mcpOff,
    folder,
    pinned,
  }),
  revive: (stored) => {
    if (typeof stored.chatId !== 'string') return null;
    const model = stored.model as ChatModel | null;
    return createChatTab({
      id: text(stored.id) || newId(),
      chatId: stored.chatId,
      title: text(stored.title),
      saved: stored.saved === true,
      draft: reviveDraft(stored.draft),
      model: model?.provider && model.model ? model : null,
      folder: text(stored.folder) || null,
      mcpOff: Array.isArray(stored.mcpOff) ? stored.mcpOff.filter((id): id is string => typeof id === 'string') : [],
      pinned: stored.pinned === true || undefined,
    });
  },
  detachBlocker: ({ chatId, draft }) =>
    isAnswering(chatId)
      ? 'The answer is still being written. Wait for it, or stop it first.'
      : draft.attachments.some((item) => item.kind === 'image')
        ? 'The message has an image that is not sent yet. Send or remove it first.'
        : null,
  isBlank: ({ saved, draft }) => !saved && !draft.text.trim() && !draft.attachments.length,
};

export const chatTabKinds = [chatKind];
