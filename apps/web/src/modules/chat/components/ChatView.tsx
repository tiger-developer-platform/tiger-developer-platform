import type { AiChat, AiChatAttachment, AiChatMessage, SendAiChatPayload } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { openCurlInClient, openSqlInEditor, saveAsNote, showSqlChanges } from '../../../core/ai/chatLink';
import { useChatPrompts, type PromptTopic } from '../../../core/ai/prompts';
import { useAiSettings } from '../../../core/ai/useAiSettings';
import { useMcpServers } from '../../../core/ai/useMcpServers';
import { errorMessage } from '../../../core/api/client';
import { primaryButtonClass } from '../../../core/components/Modal';
import { Loader2, Sparkles } from '../../../core/icons';
import { alertDialog, confirmDialog } from '../../../core/lib/dialogs';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { hasFiles } from '../../../core/lib/textFile';
import { fileAttachment, MAX_ATTACHMENTS } from '../lib/attachFile';
import { databaseOf, queryTabOf, usedTokens } from '../lib/chatList';
import { topicsOf, withPrompt } from '../lib/promptMenu';
import { pickModel, type ChatModel } from '../lib/models';
import { ask, loadChat, stopAnswer, useChatState } from '../lib/openChats';
import { answerParts } from '../lib/toolSteps';
import { chatApi } from '../api';
import { EMPTY_DRAFT, type ChatDraft, type ChatTab } from '../tabs';
import '../../../core/highlight.css';
import '../chat.css';
import Composer from './Composer';
import Markdown, { type CodeHandlers } from './Markdown';
import MessageView from './MessageView';
import ToolCalls from './ToolCalls';

interface ChatViewProps {
  tab: ChatTab;
  /** Null until the list is loaded, and for a new chat. */
  chat: AiChat | null;
  onChange: (change: Partial<ChatTab>) => void;
  onOpenSettings: () => void;
  onOpenMcpSettings: () => void;
}

/** Model new chats start with. */
const LAST_MODEL_KEY = 'tiger.chat.model';
/** This close to the end, the view follows the answer. */
const FOLLOW_PX = 60;
const NO_MESSAGES: AiChatMessage[] = [];

export default function ChatView({ tab, chat, onChange, onOpenSettings, onOpenMcpSettings }: ChatViewProps) {
  const { chatId, draft } = tab;
  const { messages: loaded, error, answering } = useChatState(chatId);
  const { settings, error: settingsError } = useAiSettings();
  const servers = useMcpServers().filter((server) => server.enabled);
  const used = servers.filter((server) => !tab.mcpOff.includes(server.id));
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
      await ask(chatId, { text, attachments, ...model, ...(replaceFrom ? { replaceFrom } : {}), ...(used.length ? { mcpServers: used.map((server) => server.id) } : {}), ...(tab.folder ? { computer: { folder: tab.folder } } : {}) }, (started) => {
        writeStorage(LAST_MODEL_KEY, model);
        onChange({ saved: true, title: started.title });
        onStart();
      });
    } catch (failure) {
      setProblem(errorMessage(failure, 'The message could not be sent.'));
    }
  };

  // For each answer, what was attached before it.
  const handlers = useMemo(() => messages.map((_, index) => codeHandlers(messages.slice(0, index))), [messages]);
  const latest = useRef({ onChange, draft });
  useEffect(() => {
    latest.current = { onChange, draft };
  });
  // Attachments arrive later, when more may have been typed.
  const setDraft = (change: (draft: ChatDraft) => Partial<ChatDraft>) => {
    const next = { ...latest.current.draft, ...change(latest.current.draft) };
    // The next change may come before this one is drawn.
    latest.current.draft = next;
    latest.current.onChange({ draft: next });
  };
  const attachFiles = async (files: File[]) => {
    setProblem(null);
    for (const file of files) {
      try {
        attach(await fileAttachment(file));
      } catch (failure) {
        setProblem(errorMessage(failure, 'The file could not be attached.'));
      }
    }
  };
  const attach = (attachment: AiChatAttachment) => {
    if (latest.current.draft.attachments.length >= MAX_ATTACHMENTS) setProblem(`A message can have up to ${MAX_ATTACHMENTS} attachments.`);
    else setDraft((current) => ({ attachments: [...current.attachments, attachment] }));
  };
  const title = chat?.title || tab.title;
  const saveNote = useCallback(
    (message: AiChatMessage) => void saveAsNote(title, message.text).catch((failure: unknown) => alertDialog(errorMessage(failure, 'The note could not be saved.'))),
    [title],
  );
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
    <div
      className="flex h-full min-h-0 flex-col bg-(--c-111318)"
      onDragOver={(event) => {
        if (hasFiles(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        if (model) void attachFiles([...event.dataTransfer.files]);
      }}
    >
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
          <Welcome onPrompt={model ? (text) => setDraft((current) => ({ text: withPrompt(current.text, text) })) : null} topics={topicsOf(draft.attachments)} />
        ) : (
          <div role="log" aria-busy={answering !== null} aria-label="Conversation" className="mx-auto flex max-w-[820px] flex-col gap-6 px-4 py-6">
            {messages.map((message, index) => (
              <MessageView
                key={message.id}
                message={message}
                providers={providers}
                handlers={handlers[index]}
                onEdit={answering ? null : edit}
                onRetry={message.role === 'assistant' && canRetry && index === messages.length - 1 ? retry : null}
                onSaveNote={saveNote}
              />
            ))}
            {answering && (
              <div className="select-text">
                {answerParts(answering.text, answering.tools).map((part, index) =>
                  part.kind === 'text' ? (
                    <Markdown key={index} text={part.text} handlers={null} />
                  ) : (
                    <ToolCalls key={index} calls={part.calls} onDecide={(callId, decision) => chatApi.decide(chatId, callId, decision)} />
                  ),
                )}
                {(answering.stopping || !answering.tools.some((call) => call.status === 'asking')) && (
                  <p className="mt-2 flex items-center gap-2 text-xs text-(--c-737d8d)">
                    <Loader2 size={13} className="animate-spin" />
                    {answering.stopping ? 'Stopping…' : answering.tools.some((call) => call.status === 'running') ? 'Using tools…' : answering.text ? 'Writing…' : 'Thinking…'}
                  </p>
                )}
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
            topics={topicsOf([...messages.flatMap((message) => message.attachments), ...draft.attachments])}
            onAttach={attach}
            onFiles={attachFiles}
            onModel={(chosen) => onChange({ model: chosen })}
            onSend={() => void send(draft, () => onChange({ draft: EMPTY_DRAFT }))}
            onStop={() => stopAnswer(chatId)}
            onOpenSettings={onOpenSettings}
            servers={servers}
            serversOff={tab.mcpOff}
            onServersOff={(mcpOff) => onChange({ mcpOff })}
            onOpenMcpSettings={onOpenMcpSettings}
            folder={tab.folder}
            onFolder={(folder) => onChange({ folder })}
            onError={setProblem}
          />
        )
      )}
    </div>
  );
}

/** What the code blocks of an answer can do, after these messages. */
function codeHandlers(before: AiChatMessage[]): CodeHandlers {
  const database = databaseOf(before);
  const tabId = queryTabOf(before);
  const openSql = (sql: string) => openSqlInEditor({ sql, connectionId: database?.connectionId ?? null, schema: database?.schema ?? null });
  return {
    mongo: database?.databaseType === 'mongodb',
    openSql,
    // Its tab may be closed by now.
    showChanges: tabId ? (sql) => void (showSqlChanges(sql, tabId) || openSql(sql)) : null,
    openCurl: (command) => {
      try {
        openCurlInClient(command);
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The command could not be read.'));
      }
    },
  };
}

/** Prompts for what is attached to the first message. */
function Welcome({ onPrompt, topics }: { onPrompt: ((text: string) => void) | null; topics: PromptTopic[] }) {
  const prompts = useChatPrompts();
  const shown = prompts.filter((prompt) => topics.includes(prompt.topic)).slice(0, 6);
  return (
    <div className="mx-auto max-w-[460px] px-6 pt-[14vh] text-center">
      <Sparkles size={26} className="mx-auto text-blue-400" />
      <h2 className="mt-3 text-base font-semibold text-(--c-e5e7eb)">What are you working on?</h2>
      <p className="mt-2 text-xs leading-relaxed text-(--c-858d9b)">
        Ask anything, or attach a query, a table structure, a request, a note, a load test or a file with +. SQL in an answer opens in the editor, and a cURL command in the HTTP client. Nothing runs on its own, and
        only what you attach is sent. With MCP servers, the model can also use other systems, and with a folder it can work on this computer; it asks you first.
      </p>
      {onPrompt && shown.length > 0 && (
        <div className="mt-5 flex flex-wrap justify-center gap-1.5">
          {shown.map((prompt, index) => (
            <button
              key={index}
              type="button"
              onClick={() => onPrompt(prompt.text)}
              title={prompt.text}
              className="rounded-full border border-(--c-343a46) px-3 py-1 text-xs text-(--c-d1d5db) hover:bg-(--c-292e39) hover:text-white"
            >
              {prompt.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
