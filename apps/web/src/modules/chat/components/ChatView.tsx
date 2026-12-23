import type { AiChat, AiChatAttachment, AiChatMessage, SendAiChatPayload } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { openCurlInClient, openSqlInEditor } from '../../../core/ai/chatLink';
import { useAiSettings } from '../../../core/ai/useAiSettings';
import { errorMessage } from '../../../core/api/client';
import { primaryButtonClass } from '../../../core/components/Modal';
import { Loader2, Sparkles } from '../../../core/icons';
import { alertDialog, confirmDialog } from '../../../core/lib/dialogs';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { databaseOf, usedTokens } from '../lib/chatList';
import { pickModel, type ChatModel } from '../lib/models';
import { ask, loadChat, stopAnswer, useChatState } from '../lib/openChats';
import { EMPTY_DRAFT, type ChatDraft, type ChatTab } from '../tabs';
import '../../../core/highlight.css';
import '../chat.css';
import Composer from './Composer';
import Markdown, { type CodeHandlers } from './Markdown';
import MessageView from './MessageView';

interface ChatViewProps {
  tab: ChatTab;
  /** Null until the list is loaded, and for a new chat. */
  chat: AiChat | null;
  onChange: (change: Partial<ChatTab>) => void;
  onOpenSettings: () => void;
}

/** Model new chats start with. */
const LAST_MODEL_KEY = 'tiger.chat.model';
/** This close to the end, the view follows the answer. */
const FOLLOW_PX = 60;
const NO_MESSAGES: AiChatMessage[] = [];

export default function ChatView({ tab, chat, onChange, onOpenSettings }: ChatViewProps) {
  const { chatId, draft } = tab;
  const { messages: loaded, error, answering } = useChatState(chatId);
  const { settings, error: settingsError } = useAiSettings();
  const [problem, setProblem] = useState<string | null>(null);
  const messages = loaded ?? NO_MESSAGES;

  const needsLoad = tab.saved && !loaded && !error && !answering;
  useEffect(() => {
    if (needsLoad) void loadChat(chatId);
  }, [needsLoad, chatId]);

  // Follows the answer, unless the user scrolled up.
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useLayoutEffect(() => {
    if (follow.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, answering]);

  const model = settings && pickModel(settings, tab.model, chat, tab.saved ? null : readStorage<ChatModel | null>(LAST_MODEL_KEY, null));
  const lastQuestion = messages.findLast((message) => message.role === 'user') ?? null;

  const send = async (question: Pick<SendAiChatPayload, 'text' | 'attachments'> & { replaceFrom?: string | null }, onStart: () => void) => {
    if (!model) return;
    setProblem(null);
    follow.current = true;
    const { text, attachments, replaceFrom } = question;
    try {
      await ask(chatId, { text, attachments, ...model, ...(replaceFrom ? { replaceFrom } : {}) }, (started) => {
        writeStorage(LAST_MODEL_KEY, model);
        onChange({ saved: true, title: started.title });
        onStart();
      });
    } catch (failure) {
      setProblem(errorMessage(failure, 'The message could not be sent.'));
    }
  };

  const database = useMemo(() => databaseOf(messages), [messages]);
  const handlers = useMemo<CodeHandlers>(
    () => ({
      mongo: database?.databaseType === 'mongodb',
      openSql: (sql) => openSqlInEditor({ sql, connectionId: database?.connectionId ?? null, schema: database?.schema ?? null }),
      openCurl: (command) => {
        try {
          openCurlInClient(command);
        } catch (failure) {
          void alertDialog(errorMessage(failure, 'The command could not be read.'));
        }
      },
    }),
    [database],
  );
  const latest = useRef({ onChange, draft });
  useEffect(() => {
    latest.current = { onChange, draft };
  });
  // Attachments arrive later, when more may have been typed.
  const setDraft = (change: (draft: ChatDraft) => Partial<ChatDraft>) => latest.current.onChange({ draft: { ...latest.current.draft, ...change(latest.current.draft) } });
  const edit = useCallback(async ({ id, text, attachments }: AiChatMessage) => {
    const { draft: unsent } = latest.current;
    const written = !unsent.replaceFrom && (unsent.text.trim() !== '' || unsent.attachments.length > 0);
    if (written && !(await confirmDialog({ message: 'Replace the message you are writing with this question?', confirmLabel: 'Replace' }))) return;
    latest.current.onChange({ draft: { text, attachments, replaceFrom: id } });
  }, []);

  const canRetry = lastQuestion !== null && !answering;
  const retry = () => lastQuestion && void send({ text: lastQuestion.text, attachments: lastQuestion.attachments, replaceFrom: lastQuestion.id }, () => {});
  const providers = settings?.providers ?? [];
  const empty = !messages.length && !answering;

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318)">
      <div
        ref={scroller}
        onScroll={({ currentTarget: view }) => {
          follow.current = view.scrollHeight - view.scrollTop - view.clientHeight < FOLLOW_PX;
        }}
        className="min-h-0 flex-1 overflow-auto"
      >
        {error && !loaded ? (
          <div className="px-4 py-16 text-center text-xs text-red-300">
            {error}
            <button type="button" onClick={() => void loadChat(chatId)} className="mt-2 block w-full text-(--c-9ca3af) underline hover:text-white">
              Try again
            </button>
          </div>
        ) : empty && tab.saved && !loaded ? (
          <Loader2 size={18} className="mx-auto mt-16 animate-spin text-(--c-626b7a)" />
        ) : empty ? (
          <Welcome />
        ) : (
          <div role="log" aria-busy={answering !== null} aria-label="Conversation" className="mx-auto flex max-w-[820px] flex-col gap-6 px-4 py-6">
            {messages.map((message, index) => (
              <MessageView
                key={message.id}
                message={message}
                providers={providers}
                handlers={handlers}
                onEdit={answering ? null : edit}
                onRetry={message.role === 'assistant' && canRetry && index === messages.length - 1 ? retry : null}
              />
            ))}
            {answering && (
              <div className="select-text">
                {answering.text && <Markdown text={answering.text} handlers={null} />}
                <p className="mt-2 flex items-center gap-2 text-xs text-(--c-737d8d)">
                  <Loader2 size={13} className="animate-spin" />
                  {answering.stopping ? 'Stopping…' : answering.text ? 'Writing…' : 'Thinking…'}
                </p>
              </div>
            )}
            {canRetry && messages.at(-1)?.role === 'user' && (
              <button type="button" onClick={retry} className="self-start text-xs text-(--c-9ca3af) underline hover:text-white">
                This question has no answer. Ask it again
              </button>
            )}
          </div>
        )}
      </div>

      {(problem ?? settingsError) && (
        <p role="alert" className="mx-auto w-full max-w-[820px] select-text px-5 pb-2 text-xs text-red-300">
          {problem ?? settingsError}
        </p>
      )}
      {settings && !model && !answering ? (
        <div className="mx-auto mb-6 w-full max-w-[520px] rounded-xl border border-(--c-343a46) bg-(--c-171b24) px-5 py-4 text-center">
          <p className="text-sm text-(--c-e5e7eb)">Set up a provider to start</p>
          <p className="mx-auto mt-1 max-w-[420px] text-xs leading-relaxed text-(--c-858d9b)">
            The chat uses your own account with Claude, OpenAI, Gemini, GitHub Copilot and others, or a model on this computer with Ollama.
          </p>
          <button type="button" onClick={onOpenSettings} className={`${primaryButtonClass} mt-3`}>
            Open AI Settings
          </button>
        </div>
      ) : (
        settings && (
          <Composer
            settings={settings}
            model={model}
            draft={draft}
            answering={answering !== null}
            stopping={answering?.stopping ?? false}
            tokens={usedTokens(messages)}
            onDraft={(change) => setDraft(() => change)}
            onAttach={(attachment: AiChatAttachment) => setDraft((current) => ({ attachments: [...current.attachments, attachment] }))}
            onModel={(chosen) => onChange({ model: chosen })}
            onSend={() => void send(draft, () => onChange({ draft: EMPTY_DRAFT }))}
            onStop={() => stopAnswer(chatId)}
            onOpenSettings={onOpenSettings}
            onError={setProblem}
          />
        )
      )}
    </div>
  );
}

function Welcome() {
  return (
    <div className="mx-auto max-w-[460px] px-6 pt-[14vh] text-center">
      <Sparkles size={26} className="mx-auto text-blue-400" />
      <h2 className="mt-3 text-base font-semibold text-(--c-e5e7eb)">What are you working on?</h2>
      <p className="mt-2 text-xs leading-relaxed text-(--c-858d9b)">
        Ask anything, or attach a query, a table structure or an HTTP request with +. SQL in an answer opens in the editor, and a cURL command in the HTTP client. Nothing runs on its own, and table data is never
        attached.
      </p>
    </div>
  );
}
