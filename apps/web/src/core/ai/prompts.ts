import { useSyncExternalStore } from 'react';

import { readStorage, writeStorage } from '../lib/storage.ts';

/** Ready-made questions for the AI chat. The user can change them and add more. */

/** What a prompt asks about; "any" fits every chat. */
export type PromptTopic = 'query' | 'schema' | 'request' | 'load' | 'any';
export const PROMPT_TOPICS: Array<{ id: PromptTopic; label: string }> = [
  { id: 'query', label: 'Query' },
  { id: 'schema', label: 'Table Structure' },
  { id: 'request', label: 'HTTP Request' },
  { id: 'load', label: 'Load Test' },
  { id: 'any', label: 'General' },
];

export interface ChatPrompt {
  name: string;
  topic: PromptTopic;
  text: string;
}

export const DEFAULT_PROMPTS: ChatPrompt[] = [
  { topic: 'query', name: 'Explain', text: 'Explain what this query does, step by step.' },
  { topic: 'query', name: 'Make Faster', text: 'How can this query be made faster? Show the changed query and the indexes that would help, and say why.' },
  { topic: 'query', name: 'Find Problems', text: 'Check this query for mistakes, risks and edge cases such as NULLs and duplicate rows. Show the corrected query.' },
  { topic: 'schema', name: 'Generate Test Data', text: 'Write INSERT statements with 20 realistic rows of test data for each of these tables, in an order that respects the foreign keys.' },
  { topic: 'schema', name: 'Review Design', text: 'Review the design of these tables: data types, keys, indexes and naming. List the problems by importance, with the SQL that fixes them.' },
  { topic: 'schema', name: 'Document', text: 'Document these tables: for each one a sentence about its purpose and a Markdown table of its columns.' },
  { topic: 'request', name: 'Explain Response', text: 'Explain this response. If the request failed, say why and how to fix it.' },
  { topic: 'request', name: 'Suggest Tests', text: 'Which cases should be tested for this API request? List them with the input and the expected status and response.' },
  { topic: 'load', name: 'Interpret Results', text: 'Interpret this load test: how did the system behave under load, where is the likely bottleneck, and what should I check or test next?' },
  { topic: 'any', name: 'Summarize', text: 'Summarize this in a few points.' },
];

const MAX_PROMPTS = 100;
const KEY = 'tiger.chat.prompts';

/** Prompts read from the storage, without what cannot be used. */
export function normalizePrompts(raw: unknown): ChatPrompt[] {
  if (!Array.isArray(raw)) return DEFAULT_PROMPTS;
  return raw
    .flatMap((item: Partial<ChatPrompt> | null) => {
      const name = typeof item?.name === 'string' ? item.name.trim().slice(0, 60) : '';
      const text = typeof item?.text === 'string' ? item.text.trim().slice(0, 10_000) : '';
      return name && text ? [{ name, text, topic: PROMPT_TOPICS.find((topic) => topic.id === item?.topic)?.id ?? 'any' }] : [];
    })
    .slice(0, MAX_PROMPTS);
}

let current: ChatPrompt[] | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  current = null;
  for (const listener of listeners) listener();
};

export const chatPrompts = (): ChatPrompt[] => (current ??= normalizePrompts(readStorage<unknown>(KEY, null)));

export function saveChatPrompts(prompts: ChatPrompt[]): void {
  writeStorage(KEY, normalizePrompts(prompts));
  changed();
}

function subscribe(listener: () => void): () => void {
  // Changed in another window.
  const onStorage = (event: StorageEvent) => event.key === KEY && changed();
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export const useChatPrompts = () => useSyncExternalStore(subscribe, chatPrompts);
