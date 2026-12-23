import type { AiChat } from '@tiger-developer-platform/contracts';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import ContextMenu from '../../../core/components/ContextMenu';
import { Loader2, MessageSquareText, Plus, Search, X } from '../../../core/icons';
import { chatApi } from '../api';
import { groupByDate } from '../lib/chatList';

export interface ChatActions {
  open: (chat: AiChat) => void;
  create: () => void;
  rename: (chat: AiChat, title: string) => void;
  remove: (chat: AiChat) => void;
  reload: () => void;
}

interface ChatPanelProps {
  chats: AiChat[] | null;
  error: string | null;
  activeChatId: string | null;
  actions: ChatActions;
}

const SEARCH_DELAY_MS = 200;

/** Sidebar: the chats, last used first, and search in their messages. */
export default function ChatPanel({ chats, error, activeChatId, actions }: ChatPanelProps) {
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<{ query: string; chats: AiChat[]; error: string | null } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; chat: AiChat } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const query = search.trim();

  useEffect(() => {
    if (!query) return;
    let live = true;
    const timer = window.setTimeout(() => {
      chatApi.list(query).then(
        (result) => live && setFound({ query, chats: result, error: null }),
        (failure: unknown) => live && setFound({ query, chats: [], error: errorMessage(failure, 'The search failed.') }),
      );
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // Searched again when the chats changed.
  }, [query, chats]);

  const shown = query ? (found?.chats ?? null) : chats;
  const problem = query ? found?.error : error;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 pb-2 pt-3">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-(--c-2b303b) bg-(--c-111318) px-2">
          <Search size={13} className="shrink-0 text-(--c-626b7a)" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSearch('');
            }}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-7 min-w-0 flex-1 bg-transparent text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563)"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label="Clear search" className="text-(--c-626b7a) hover:text-white">
              <X size={12} />
            </button>
          )}
        </div>
        <button type="button" onClick={actions.create} title="New chat" aria-label="New chat" className="shrink-0 rounded-md p-1.5 text-gray-400 hover:bg-(--c-292e39)">
          <Plus size={15} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {problem ? (
          <div className="px-4 py-6 text-center text-xs text-red-300">
            {problem}
            <button type="button" onClick={actions.reload} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">
              Try again
            </button>
          </div>
        ) : !shown ? (
          <Loader2 size={14} className="mx-auto mt-6 animate-spin text-(--c-626b7a)" />
        ) : !shown.length ? (
          <p className="px-4 py-6 text-center text-xs leading-relaxed text-(--c-626b7a)">
            {query ? 'No chat matches.' : 'Ask an AI model about your queries, schemas and requests. Chats are kept on this computer.'}
          </p>
        ) : (
          groupByDate(shown).map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h3 className="px-3 pb-1 pt-2.5 text-[10.5px] font-medium text-(--c-626b7a)">{group.label}</h3>
              <ul>
                {group.chats.map((chat) => (
                  <li key={chat.id}>
                    {renaming === chat.id ? (
                      <input
                        autoFocus
                        defaultValue={chat.title}
                        aria-label="Chat name"
                        maxLength={200}
                        onFocus={(event) => event.currentTarget.select()}
                        onBlur={(event) => {
                          const title = event.currentTarget.value.trim();
                          if (title && title !== chat.title) actions.rename(chat, title);
                          setRenaming(null);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') event.currentTarget.value = chat.title;
                          if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur();
                        }}
                        className="mx-2 h-7 w-[calc(100%-16px)] rounded border border-blue-500 bg-(--c-111318) px-2 text-xs text-(--c-d5d8df) outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        title={chat.title}
                        aria-current={chat.id === activeChatId ? 'page' : undefined}
                        onClick={() => actions.open(chat)}
                        onKeyDown={(event) => {
                          if (event.key === 'F2') setRenaming(chat.id);
                          if (event.key === 'Delete') actions.remove(chat);
                        }}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          setMenu({ x: event.clientX, y: event.clientY, chat });
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs outline-none hover:bg-(--c-202530) focus-visible:bg-(--c-202530) ${chat.id === activeChatId ? 'bg-blue-500/10 text-white' : 'text-(--c-c4c9d2)'}`}
                      >
                        <MessageSquareText size={13} className="shrink-0 text-(--c-737d8d)" />
                        <span className="truncate">{chat.title}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            { label: 'Open', onSelect: () => actions.open(menu.chat) },
            { label: 'Rename', onSelect: () => setRenaming(menu.chat.id) },
            { separator: true },
            { label: 'Delete…', onSelect: () => actions.remove(menu.chat) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
