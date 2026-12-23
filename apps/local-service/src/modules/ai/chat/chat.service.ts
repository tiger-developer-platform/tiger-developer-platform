import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import type { AiChat, AiChatAttachment, AiChatDetail, AiChatEvent, AiChatMessage, AiProviderId, SendAiChatPayload } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';

import { StorageService } from '../../../core/storage/storage.service';
import { foldText } from '../../notes/note-content';
import type { AiChatTurn } from '../ai-client';
import { AiService } from '../ai.service';
import { AiSettingsService } from '../ai-settings.service';
import { CHAT_SYSTEM_PROMPT, questionText } from './chat-prompt';

interface ChatRow {
  id: string;
  title: string;
  provider: AiProviderId;
  model: string;
  created_at: string;
  updated_at: string;
}

interface MessageRow {
  id: string;
  role: AiChatMessage['role'];
  text: string;
  attachments_json: string;
  provider: AiProviderId | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  status: AiChatMessage['status'];
  error: string | null;
  created_at: string;
}

const TITLE_LENGTH = 60;
const IMAGE_PROBLEM = /image|vision|modal|returned an error \((400|404|415|422)\)/i;

const toChat = (row: ChatRow): AiChat => ({
  id: row.id,
  title: row.title,
  provider: row.provider,
  model: row.model,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
const toMessage = (row: MessageRow): AiChatMessage => ({
  id: row.id,
  role: row.role,
  text: row.text,
  attachments: JSON.parse(row.attachments_json) as AiChatAttachment[],
  provider: row.provider,
  model: row.model,
  inputTokens: row.input_tokens,
  outputTokens: row.output_tokens,
  status: row.status,
  error: row.error,
  createdAt: row.created_at,
});

/** Conversations with the AI providers, kept on this computer. */
@Injectable()
export class ChatService implements OnModuleDestroy {
  private readonly logger = new Logger(ChatService.name);
  /** Chats being answered. */
  private readonly answering = new Map<string, AbortController>();

  constructor(
    private readonly storage: StorageService,
    private readonly settings: AiSettingsService,
    private readonly ai: AiService,
  ) {}

  onModuleDestroy(): void {
    for (const stop of this.answering.values()) stop.abort();
  }

  private get db() {
    return this.storage.getDatabase();
  }

  list(query: string): AiChat[] {
    const words = foldText(query).split(/\s+/).filter(Boolean);
    const rows = this.db.prepare('SELECT * FROM ai_chats ORDER BY updated_at DESC, id').all() as ChatRow[];
    if (!words.length) return rows.map(toChat);
    // Every word in one message, or in the title.
    const found = new Set(
      this.db
        .prepare(`SELECT DISTINCT chat_id FROM ai_chat_messages WHERE ${words.map(() => 'instr(search_text, ?) > 0').join(' AND ')}`)
        .pluck()
        .all(...words) as string[],
    );
    return rows.filter((row) => found.has(row.id) || words.every((word) => foldText(row.title).includes(word))).map(toChat);
  }

  get(id: string): AiChatDetail {
    return { ...this.chat(id), messages: this.messages(id) };
  }

  rename(id: string, title: string): AiChat {
    const name = title.trim();
    if (!name) throw new BadRequestException('Enter a name.');
    this.chat(id);
    this.db.prepare('UPDATE ai_chats SET title = ? WHERE id = ?').run(name, id);
    return this.chat(id);
  }

  stop(id: string): void {
    this.answering.get(id)?.abort();
  }

  delete(id: string): void {
    this.stop(id);
    this.db.prepare('DELETE FROM ai_chats WHERE id = ?').run(id);
  }

  /** Saves the question, asks the provider and saves the answer, also one that was stopped or failed. */
  async send(id: string, payload: SendAiChatPayload, emit: (event: AiChatEvent) => void, signal: AbortSignal): Promise<void> {
    if (this.answering.has(id)) throw new ConflictException('This chat is still being answered. Wait for the answer or stop it.');
    if (!payload.text.trim() && !payload.attachments.length) throw new BadRequestException('Enter a message.');
    const client = this.ai.client(this.settings.connectionTo(payload.provider, payload.model));

    const stop = new AbortController();
    const onAbort = () => stop.abort();
    signal.addEventListener('abort', onAbort);
    this.answering.set(id, stop);
    try {
      const question = this.saveQuestion(id, payload);
      const chat = this.chat(id);
      emit({ type: 'start', chat, question });

      const answer: Omit<AiChatMessage, 'id' | 'createdAt'> = {
        role: 'assistant',
        text: '',
        attachments: [],
        provider: payload.provider,
        model: payload.model.trim(),
        inputTokens: 0,
        outputTokens: 0,
        status: 'done',
        error: null,
      };
      const turns = toTurns(this.messages(id));
      try {
        const { end, ...served } = await client.chat({ system: CHAT_SYSTEM_PROMPT, turns }, stop.signal, (text) => {
          if (stop.signal.aborted) return;
          answer.text += text;
          emit({ type: 'text', text });
        });
        Object.assign(answer, served);
        if (end === 'cut') answer.status = 'cut';
        if (end === 'declined') Object.assign(answer, { text: '', status: 'failed', error: 'The model declined to answer this.' });
        else if (!answer.text.trim()) Object.assign(answer, { status: 'failed', error: 'The model sent an empty answer. Try again, or choose another model.' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Providers word this differently, and some only say that the request is wrong.
        const hint = turns.some((turn) => turn.images?.length) && IMAGE_PROBLEM.test(message) ? ' This chat has an image, which not every model can read. Choose another model, or ask without it.' : '';
        if (!stop.signal.aborted) Object.assign(answer, { status: 'failed', error: message + hint });
      }
      if (stop.signal.aborted) Object.assign(answer, { status: 'stopped', error: null });
      this.saveAnswer(chat, answer, emit);
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.answering.delete(id);
    }
  }

  private saveQuestion(id: string, { text, attachments, provider, model, replaceFrom }: SendAiChatPayload): AiChatMessage {
    return this.db.transaction(() => {
      const now = new Date().toISOString();
      if (replaceFrom) {
        const position = this.db.prepare("SELECT position FROM ai_chat_messages WHERE id = ? AND chat_id = ? AND role = 'user'").pluck().get(replaceFrom, id);
        if (position === undefined) throw new NotFoundException('The question to ask again is no longer there.');
        this.db.prepare('DELETE FROM ai_chat_messages WHERE chat_id = ? AND position >= ?').run(id, position);
      }
      this.db
        .prepare(
          `INSERT INTO ai_chats (id, title, provider, model, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET provider = excluded.provider, model = excluded.model, updated_at = excluded.updated_at`,
        )
        .run(id, titleOf(text, attachments), provider, model.trim(), now, now);
      return this.insert(id, {
        role: 'user',
        text: text.trim(),
        attachments,
        provider: null,
        model: null,
        inputTokens: 0,
        outputTokens: 0,
        status: 'done',
        error: null,
      });
    })();
  }

  private saveAnswer(chat: AiChat, answer: Omit<AiChatMessage, 'id' | 'createdAt'>, emit: (event: AiChatEvent) => void): void {
    const { id } = chat;
    try {
      // Deleted while it was being answered.
      if (!this.db.prepare('SELECT 1 FROM ai_chats WHERE id = ?').get(id)) return;
      const saved = this.insert(id, answer);
      this.db.prepare('UPDATE ai_chats SET updated_at = ? WHERE id = ?').run(saved.createdAt, id);
      emit({ type: 'end', chat: this.chat(id), answer: saved });
    } catch (error) {
      // The app is closing, or the disk is full.
      this.logger.warn(`An answer could not be saved: ${String(error)}`);
      emit({
        type: 'end',
        chat,
        answer: { ...answer, id: randomUUID(), createdAt: new Date().toISOString(), status: 'failed', error: 'The answer could not be saved.' },
      });
    }
  }

  private insert(chatId: string, message: Omit<AiChatMessage, 'id' | 'createdAt'>): AiChatMessage {
    const saved: AiChatMessage = { ...message, id: randomUUID(), createdAt: new Date().toISOString() };
    this.db
      .prepare(
        `INSERT INTO ai_chat_messages (id, chat_id, role, text, search_text, attachments_json, provider, model, input_tokens, output_tokens, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        saved.id,
        chatId,
        saved.role,
        saved.text,
        foldText([saved.text, ...saved.attachments.map((item) => item.title)].join('\n')),
        JSON.stringify(saved.attachments),
        saved.provider,
        saved.model,
        saved.inputTokens,
        saved.outputTokens,
        saved.status,
        saved.error,
        saved.createdAt,
      );
    return saved;
  }

  private chat(id: string): AiChat {
    const row = this.db.prepare('SELECT * FROM ai_chats WHERE id = ?').get(id) as ChatRow | undefined;
    if (!row) throw new NotFoundException('Chat not found.');
    return toChat(row);
  }

  private messages(id: string): AiChatMessage[] {
    return (this.db.prepare('SELECT * FROM ai_chat_messages WHERE chat_id = ? ORDER BY position').all(id) as MessageRow[]).map(toMessage);
  }
}

function titleOf(text: string, attachments: AiChatAttachment[]): string {
  const line = text.trim().replace(/\s+/g, ' ') || attachments[0]?.title || 'New Chat';
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH).trimEnd()}…` : line;
}

/** The conversation for the provider: alternating turns, without answers that never came. */
export function toTurns(messages: AiChatMessage[]): AiChatTurn[] {
  const turns: AiChatTurn[] = [];
  for (const message of messages) {
    const text = message.role === 'user' ? questionText(message) : message.text;
    if (!text.trim()) continue;
    const last = turns.at(-1);
    const images = message.attachments.flatMap(({ kind, image }) => (kind === 'image' && image ? [image] : []));
    if (last?.role === message.role) {
      last.text += `\n\n${text}`;
      if (images.length) last.images = [...(last.images ?? []), ...images];
    } else turns.push({ role: message.role, text, ...(images.length ? { images } : {}) });
  }
  return turns;
}
