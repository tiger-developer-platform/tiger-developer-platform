import type { AiChatAttachment } from '@tiger-developer-platform/contracts';

import { PROMPT_TOPICS, type ChatPrompt, type PromptTopic } from '../../../core/ai/prompts.ts';
import type { MenuEntry } from '../../../core/lib/menu.ts';

/** What the attachments are about, the last one first; "any" for notes, files and images. */
export function topicsOf(attachments: AiChatAttachment[]): PromptTopic[] {
  const topics = attachments.map(({ kind }) => PROMPT_TOPICS.find((topic) => topic.id === kind)?.id ?? 'any');
  return [...new Set(topics.reverse())];
}

/** The message with a prompt added after what is written. */
export const withPrompt = (text: string, prompt: string) => (text.trim() ? `${text.trimEnd()}\n\n${prompt}` : prompt);

/** Prompts that fit what is attached, then the others by topic. */
export function promptMenu(prompts: ChatPrompt[], topics: PromptTopic[], choose: (prompt: ChatPrompt) => void): MenuEntry[] {
  const entry = (prompt: ChatPrompt): MenuEntry => ({ label: prompt.name, onSelect: () => choose(prompt) });
  const fitting = topics.flatMap((topic) => prompts.filter((prompt) => prompt.topic === topic)).map(entry);
  const others = PROMPT_TOPICS.filter(({ id }) => !topics.includes(id)).flatMap(({ id, label }): MenuEntry[] => {
    const items = prompts.filter((prompt) => prompt.topic === id);
    return items.length ? [{ label, onSelect: () => {}, submenu: items.map(entry) }] : [];
  });
  return [...fitting, ...(fitting.length && others.length ? [{ separator: true } as const] : []), ...others];
}
