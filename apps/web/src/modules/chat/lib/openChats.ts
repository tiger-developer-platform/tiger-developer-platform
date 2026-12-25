import type { AiChat, AiChatMessage, AiChatToolCall, SendAiChatPayload } from '@tiger-developer-platform/contracts';
import { useSyncExternalStore } from 'react';

import { errorMessage } from '../../../core/api/client';
import { chatApi } from '../api';
import { withCall } from './toolSteps';

/**
 * Messages of the chats used in this window. They are kept outside React, so
 * an answer goes on while its tab is hidden or closed.
 */
export interface ChatState {
  /** Null until they are loaded. */
  messages: AiChatMessage[] | null;
  error: string | null;
  answering: { text: string; tools: AiChatToolCall[]; stopping: boolean } | null;
}

const EMPTY: ChatState = { messages: null, error: null, answering: null };
/** Text is shown in steps of this length; drawing every piece would be slow. */
const DRAW_MS = 50;

const states = new Map<string, ChatState>();
const listeners = new Set<() => void>();
/** Called when the list of chats changed. */
const listListeners = new Set<() => void>();

const stateOf = (chatId: string) => states.get(chatId) ?? EMPTY;
function patch(chatId: string, change: Partial<ChatState>): void {
  states.set(chatId, { ...stateOf(chatId), ...change });
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
export const useChatState = (chatId: string): ChatState => useSyncExternalStore(subscribe, () => stateOf(chatId));
export const isAnswering = (chatId: string) => stateOf(chatId).answering !== null;

// Other windows

type Message = { chatId: string; deleted?: boolean };
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('tiger.chats');

channel?.addEventListener('message', ({ data }: MessageEvent<Message>) => {
  const state = states.get(data.chatId);
  if (data.deleted) states.delete(data.chatId);
  else if (state?.messages && !state.answering) void loadChat(data.chatId);
  for (const listener of listListeners) listener();
});

/** Tells the list here and in other windows. */
function announce(message: Message): void {
  channel?.postMessage(message);
  for (const listener of listListeners) listener();
}

export function watchChatList(listener: () => void): () => void {
  listListeners.add(listener);
  return () => void listListeners.delete(listener);
}

export async function loadChat(chatId: string): Promise<void> {
  try {
    const { messages } = await chatApi.get(chatId);
    if (!stateOf(chatId).answering) patch(chatId, { messages, error: null });
  } catch (failure) {
    if (!stateOf(chatId).answering) patch(chatId, { error: errorMessage(failure, 'The chat could not be loaded.') });
  }
}

/**
 * Asks in the chat and collects the answer. Rejects only when nothing was
 * sent; later problems are saved with the answer.
 */
export async function ask(chatId: string, payload: SendAiChatPayload, onStart: (chat: AiChat) => void): Promise<void> {
  if (isAnswering(chatId)) return;
  patch(chatId, { answering: { text: '', tools: [], stopping: false } });
  let text = '';
  let tools: AiChatToolCall[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let started = false;
  let ended = false;
  const draw = () => {
    timer = null;
    const { answering } = stateOf(chatId);
    if (answering) patch(chatId, { answering: { ...answering, text, tools } });
  };
  const end = (answer: AiChatMessage) => {
    ended = true;
    if (timer !== null) clearTimeout(timer);
    // Deleted meanwhile.
    if (states.has(chatId)) patch(chatId, { messages: [...(stateOf(chatId).messages ?? []), answer], answering: null });
  };
  try {
    await chatApi.send(chatId, payload, (event) => {
      if (event.type === 'start') {
        started = true;
        const messages = stateOf(chatId).messages ?? [];
        const cut = payload.replaceFrom ? messages.findIndex((message) => message.id === payload.replaceFrom) : -1;
        patch(chatId, { messages: [...(cut === -1 ? messages : messages.slice(0, cut)), event.question], error: null });
        onStart(event.chat);
        announce({ chatId });
      } else if (event.type === 'text') {
        text += event.text;
        timer ??= setTimeout(draw, DRAW_MS);
      } else if (event.type === 'tool') {
        tools = withCall(tools, event.call);
        timer ??= setTimeout(draw, DRAW_MS);
      } else {
        end(event.answer);
        announce({ chatId });
      }
    });
  } catch (failure) {
    if (!started) {
      patch(chatId, { answering: null });
      throw failure;
    }
  }
  if (ended) return;
  end({
    id: `lost-${Date.now()}`,
    role: 'assistant',
    text,
    attachments: [],
    provider: payload.provider,
    model: payload.model,
    inputTokens: 0,
    outputTokens: 0,
    status: 'failed',
    error: 'The connection was lost before the answer was complete.',
    tools: tools.map((call) => (call.status === 'asking' || call.status === 'running' ? { ...call, status: 'stopped' } : call)),
    createdAt: new Date().toISOString(),
  });
}

export function stopAnswer(chatId: string): void {
  const { answering } = stateOf(chatId);
  if (!answering || answering.stopping) return;
  patch(chatId, { answering: { ...answering, stopping: true } });
  chatApi.stop(chatId).catch(() => {
    const current = stateOf(chatId).answering;
    if (current) patch(chatId, { answering: { ...current, stopping: false } });
  });
}

export async function deleteChat(chatId: string): Promise<void> {
  await chatApi.remove(chatId);
  states.delete(chatId);
  announce({ chatId, deleted: true });
}

export async function renameChat(chatId: string, title: string): Promise<void> {
  await chatApi.rename(chatId, title);
  announce({ chatId });
}
