import type { AiChatAttachment, AiSettings, McpServer } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState } from 'react';

import { chatSources, type ChatSource } from '../../../core/ai/chatLink';
import { errorMessage } from '../../../core/api/client';
import { chatPrompts, type ChatPrompt, type PromptTopic } from '../../../core/ai/prompts';
import ContextMenu from '../../../core/components/ContextMenu';
import { ArrowUp, ListTodo, Loader2, Network, Plus, Square, X } from '../../../core/icons';
import type { MenuEntry } from '../../../core/lib/menu';
import { pickFiles } from '../lib/attachFile';
import { promptMenu, withPrompt } from '../lib/promptMenu';
import { providerLabel, type ChatModel } from '../lib/models';
import { EMPTY_DRAFT, type ChatDraft } from '../tabs';
import AttachmentChips from './AttachmentChips';
import ModelPicker from './ModelPicker';
import PromptsDialog from './PromptsDialog';

interface ComposerProps {
  settings: AiSettings;
  model: ChatModel | null;
  draft: ChatDraft;
  answering: boolean;
  stopping: boolean;
  /** Tokens of the whole chat. */
  tokens: number;
  onDraft: (change: Partial<ChatDraft>) => void;
  onAttach: (attachment: AiChatAttachment) => void;
  onFiles: (files: File[]) => Promise<void>;
  /** What is attached in the chat; its prompts come first. */
  topics: PromptTopic[];
  onModel: (model: ChatModel) => void;
  onSend: () => void;
  onStop: () => void;
  onOpenSettings: () => void;
  /** MCP servers that are on, and the ids of those this chat does not use. */
  servers: McpServer[];
  serversOff: string[];
  onServersOff: (ids: string[]) => void;
  onOpenMcpSettings: () => void;
  onError: (message: string) => void;
}

/** What the tools have open, one submenu for each kind. */
function sourceMenu(sources: ChatSource[], choose: (source: ChatSource) => void): MenuEntry[] {
  const groups = [...new Set(sources.map((source) => source.group))];
  if (!groups.length) return [{ label: 'Nothing is open in the tools', disabled: true, onSelect: () => {} }];
  return groups.map((group) => ({
    label: group,
    onSelect: () => {},
    submenu: sources.filter((source) => source.group === group).map((source) => ({ label: source.label, onSelect: () => choose(source) })),
  }));
}

export default function Composer({ settings, model, draft, answering, stopping, tokens, topics, onDraft, onAttach, onFiles, onModel, onSend, onStop, onOpenSettings, servers, serversOff, onServersOff, onOpenMcpSettings, onError }: ComposerProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const [attaching, setAttaching] = useState(false);
  const [editingPrompts, setEditingPrompts] = useState<{ initial: ChatPrompt | null } | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const canSend = Boolean(model) && !answering && !attaching && (draft.text.trim() !== '' || draft.attachments.length > 0);

  // Ready to type after an attachment or an earlier question was put here.
  useEffect(() => {
    if (input.current?.offsetParent) input.current.focus();
  }, [draft.attachments.length, draft.replaceFrom]);

  const choose = (source: ChatSource) => {
    setAttaching(true);
    source
      .load()
      .then(onAttach, (failure: unknown) => onError(errorMessage(failure, 'It could not be attached.')))
      .finally(() => setAttaching(false));
  };

  const addFiles = (files: File[]) => {
    if (!files.length) return;
    setAttaching(true);
    void onFiles(files).finally(() => setAttaching(false));
  };
  const attachItems = (): MenuEntry[] => [{ label: 'File or Image…', onSelect: () => void pickFiles().then(addFiles) }, { separator: true }, ...sourceMenu(chatSources(), choose)];
  const promptItems = (): MenuEntry[] => {
    const text = draft.text.trim();
    return [
      ...promptMenu(chatPrompts(), topics, (prompt) => {
        onDraft({ text: withPrompt(draft.text, prompt.text) });
        input.current?.focus();
      }),
      { separator: true },
      { label: 'Save Message as Prompt…', disabled: !text, onSelect: () => setEditingPrompts({ initial: { name: text.split('\n')[0].slice(0, 40), topic: topics[0] ?? 'any', text } }) },
      { label: 'Edit Prompts…', onSelect: () => setEditingPrompts({ initial: null }) },
    ];
  };
  const used = servers.filter((server) => !serversOff.includes(server.id)).length;
  const serverItems = (): MenuEntry[] => [
    ...servers.map(({ id, name }) => ({
      label: name,
      checked: !serversOff.includes(id),
      onSelect: () => onServersOff(serversOff.includes(id) ? serversOff.filter((item) => item !== id) : [...serversOff, id]),
    })),
    ...(servers.length ? [{ separator: true as const }] : []),
    { label: servers.length ? 'MCP Servers…' : 'Add an MCP Server…', onSelect: onOpenMcpSettings },
  ];
  const openMenu = (button: HTMLElement, items: MenuEntry[]) => {
    const rect = button.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.top - 4, items });
  };

  return (
    <div className="mx-auto w-full max-w-[820px] px-4 pb-3">
      <div className="rounded-xl border border-(--c-343a46) bg-(--c-171b24) focus-within:border-(--c-4b5563)">
        {draft.replaceFrom && (
          <div className="flex items-center gap-2 border-b border-(--c-2b303b) px-3 py-1.5 text-[11.5px] text-(--c-9ca3af)">
            <span className="mr-auto">Editing an earlier question. It and everything after it are replaced.</span>
            <button type="button" onClick={() => onDraft(EMPTY_DRAFT)} title="Cancel the edit" aria-label="Cancel the edit" className="hover:text-white">
              <X size={12} />
            </button>
          </div>
        )}
        {draft.attachments.length > 0 && (
          <div className="px-3 pt-2.5">
            <AttachmentChips attachments={draft.attachments} onRemove={(index) => onDraft({ attachments: draft.attachments.filter((_, item) => item !== index) })} />
          </div>
        )}
        <textarea
          ref={input}
          autoFocus
          value={draft.text}
          onChange={(event) => onDraft({ text: event.target.value })}
          onKeyDown={(event) => {
            // Enter can also confirm a composed character.
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (canSend) onSend();
          }}
          onPaste={(event) => {
            // Text copied from an office program comes with an image of itself.
            const files = [...event.clipboardData.files];
            if (!files.length || event.clipboardData.getData('text/plain')) return;
            event.preventDefault();
            addFiles(files);
          }}
          rows={2}
          placeholder="Ask about SQL, a schema, an API or your code"
          aria-label="Message"
          className="block max-h-[40vh] w-full resize-none bg-transparent px-3.5 py-2.5 text-[13.5px] leading-relaxed text-(--c-e5e7eb) outline-none [field-sizing:content] placeholder:text-(--c-626b7a)"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <button
            type="button"
            disabled={attaching}
            onClick={(event) => openMenu(event.currentTarget, attachItems())}
            title="Attach something from the tools, a file or an image (images can also be pasted)"
            aria-label="Attach"
            className="shrink-0 rounded-md p-1.5 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white"
          >
            {attaching ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
          </button>
          <button
            type="button"
            onClick={(event) => openMenu(event.currentTarget, promptItems())}
            title="Prompts"
            aria-label="Prompts"
            aria-haspopup="menu"
            className="shrink-0 rounded-md p-1.5 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white"
          >
            <ListTodo size={15} />
          </button>
          <button
            type="button"
            onClick={(event) => openMenu(event.currentTarget, serverItems())}
            title="MCP servers this chat can use"
            aria-label={`MCP servers: ${used} used`}
            aria-haspopup="menu"
            className={`flex shrink-0 items-center gap-1 rounded-md p-1.5 text-[11px] hover:bg-(--c-292e39) hover:text-white ${used ? 'text-blue-400' : 'text-(--c-9ca3af)'}`}
          >
            <Network size={15} />
            {used > 0 && used}
          </button>
          <ModelPicker settings={settings} value={model} onChange={onModel} onOpenSettings={onOpenSettings} />
          {answering ? (
            <button
              type="button"
              onClick={onStop}
              disabled={stopping}
              title="Stop the answer"
              aria-label="Stop the answer"
              className="ml-auto shrink-0 rounded-lg bg-(--c-343a46) p-2 text-(--c-e5e7eb) hover:bg-(--c-404757) disabled:opacity-50"
            >
              <Square size={13} />
            </button>
          ) : (
            <button
              type="button"
              onClick={onSend}
              disabled={!canSend}
              title="Send (Enter)"
              aria-label="Send"
              className="ml-auto shrink-0 rounded-lg bg-blue-600 p-2 text-[white] hover:bg-blue-500 disabled:opacity-40"
            >
              <ArrowUp size={14} />
            </button>
          )}
        </div>
      </div>
      <p className="mt-1.5 flex gap-3 px-1 text-[10.5px] text-(--c-626b7a)">
        <span className="min-w-0 flex-1">
          {model && `Goes to ${providerLabel(settings.providers, model.provider)}: ${used ? `this conversation, its attachments, and the MCP tools with what they return` : 'this conversation and its attachments, nothing else'}.`} Answers can be wrong; check SQL before running it.
        </span>
        {tokens > 0 && (
          <span className="shrink-0" title="Tokens read and written in this chat. Each question sends the conversation again.">
            {new Intl.NumberFormat('en-US').format(tokens)} tokens used
          </span>
        )}
      </p>
      {editingPrompts && <PromptsDialog initial={editingPrompts.initial} onClose={() => setEditingPrompts(null)} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}
