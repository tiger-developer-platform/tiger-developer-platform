import { useState } from 'react';

import { DEFAULT_PROMPTS, PROMPT_TOPICS, saveChatPrompts, useChatPrompts, type ChatPrompt, type PromptTopic } from '../../../core/ai/prompts';
import Modal, { inputClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Plus, Trash2 } from '../../../core/icons';

const showSelected = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

/** The ready-made prompts: the list on the left, the chosen one on the right. */
export default function PromptsDialog({ initial, onClose }: { initial: ChatPrompt | null; onClose: () => void }) {
  const saved = useChatPrompts();
  const [prompts, setPrompts] = useState(() => (initial ? [...saved, initial] : saved));
  const [selected, setSelected] = useState(initial ? saved.length : 0);
  const index = Math.min(selected, prompts.length - 1);
  const current = prompts[index] ?? null;
  const incomplete = prompts.some((prompt) => !prompt.name.trim() || !prompt.text.trim());

  const update = (patch: Partial<ChatPrompt>) => setPrompts(prompts.map((item, position) => (position === index ? { ...item, ...patch } : item)));

  return (
    <Modal
      title="Prompts"
      subtitle="Ready-made questions for the chat and the menus of the tools. Write them in your language to be answered in it."
      widthClass="max-w-[760px]"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={() => setPrompts(DEFAULT_PROMPTS)} title="Replace the list with the built-in prompts" className={`${secondaryButtonClass} mr-auto`}>
            Defaults
          </button>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
          <button
            type="button"
            disabled={incomplete}
            title={incomplete ? 'Every prompt needs a name and a text' : undefined}
            onClick={() => {
              saveChatPrompts(prompts);
              onClose();
            }}
            className={primaryButtonClass}
          >
            Save
          </button>
        </>
      }
    >
      <div className="flex h-[380px] gap-3 p-4">
        <div className="flex w-52 shrink-0 flex-col rounded-md border border-(--c-2b303b)">
          <div className="flex-1 overflow-y-auto py-1">
            {PROMPT_TOPICS.map((topic) => {
              const items = prompts.map((prompt, position) => ({ prompt, position })).filter(({ prompt }) => prompt.topic === topic.id);
              return items.length ? (
                <section key={topic.id} aria-label={topic.label}>
                  <h3 className="px-3 pb-0.5 pt-2 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-737d8d)">{topic.label}</h3>
                  {items.map(({ prompt, position }) => (
                    <button
                      key={position}
                      ref={position === index ? showSelected : undefined}
                      type="button"
                      aria-pressed={position === index}
                      onClick={() => setSelected(position)}
                      className={`block w-full truncate px-3 py-1.5 text-left text-xs ${position === index ? 'bg-blue-500/10 text-blue-400' : 'text-(--c-d5d8df) hover:bg-(--c-252b36)'}`}
                    >
                      {prompt.name || 'Untitled'}
                    </button>
                  ))}
                </section>
              ) : null;
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              setPrompts([...prompts, { name: 'New prompt', topic: current?.topic ?? 'any', text: '' }]);
              setSelected(prompts.length);
            }}
            className="flex items-center justify-center gap-1 border-t border-(--c-2b303b) py-1.5 text-xs text-(--c-aab1bd) hover:text-white"
          >
            <Plus size={12} /> Add
          </button>
        </div>
        {current ? (
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <input value={current.name} maxLength={60} onChange={(event) => update({ name: event.target.value })} aria-label="Name" placeholder="Name" className={inputClass} />
              </div>
              <div className="w-40 shrink-0">
                <select value={current.topic} onChange={(event) => update({ topic: event.target.value as PromptTopic })} aria-label="Used for" title="Where the prompt is offered" className={inputClass}>
                  {PROMPT_TOPICS.map((topic) => (
                    <option key={topic.id} value={topic.id}>
                      {topic.label}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPrompts(prompts.filter((_, position) => position !== index));
                  setSelected(Math.max(0, index - 1));
                }}
                title="Delete prompt"
                aria-label="Delete prompt"
                className="shrink-0 rounded-md border border-(--c-343a46) px-2 text-(--c-aab1bd) hover:text-red-400"
              >
                <Trash2 size={14} />
              </button>
            </div>
            <textarea
              value={current.text}
              maxLength={10_000}
              onChange={(event) => update({ text: event.target.value })}
              aria-label="Prompt text"
              placeholder="What should the model do?"
              className={`${inputClass} flex-1 resize-none text-xs leading-5`}
            />
          </div>
        ) : (
          <p className="flex flex-1 items-center justify-center text-xs text-(--c-737d8d)">Add a prompt to get started.</p>
        )}
      </div>
    </Modal>
  );
}
