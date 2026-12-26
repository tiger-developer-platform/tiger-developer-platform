import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnModuleDestroy } from '@nestjs/common';
import type { AiChat, AiChatAttachment, AiChatDetail, AiChatEvent, AiChatMessage, AiChatToolCall, AiProviderId, AiToolDecision, SendAiChatPayload } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';

import { StorageService } from '../../../core/storage/storage.service';
import { foldText } from '../../notes/note-content';
import type { AiChatTool, AiChatTools, AiChatTurn, AiToolResult } from '../ai-client';
import { AiService } from '../ai.service';
import { AiSettingsService } from '../ai-settings.service';
import { COMPUTER, computerFacts, type ComputerTool, computerTools } from '../computer/computer-tools';
import type { OfferedTool } from '../mcp/mcp-tools';
import { McpService } from '../mcp/mcp.service';
import { earlierResults, questionText, systemPrompt } from './chat-prompt';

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
  tools_json: string;
  created_at: string;
}

/** A tool of any origin, as the chat offers and runs it. */
interface Offered extends AiChatTool {
  server: string;
  tool: string;
  computer: boolean;
  /** Before the user is asked; fails when the call cannot be made. */
  prepare: (input: Record<string, unknown>) => Promise<{
    allowed: () => boolean;
    /** The user allowed more than this one call. */
    remember: (decision: 'chat' | 'always') => void;
    shown?: Pick<AiChatToolCall, 'note' | 'always' | 'reads'>;
  }>;
  run: (input: Record<string, unknown>, signal: AbortSignal, onOutput: (output: string) => void) => Promise<AiToolResult>;
}

const TITLE_LENGTH = 60;
const TOOL_PROBLEM = /tool|function/i;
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
  tools: JSON.parse(row.tools_json) as AiChatToolCall[],
  createdAt: row.created_at,
});

/** Conversations with the AI providers, kept on this computer. */
@Injectable()
export class ChatService implements OnModuleDestroy {
  private readonly logger = new Logger(ChatService.name);
  /** Chats being answered. */
  private readonly answering = new Map<string, AbortController>();
  /** Tool calls that wait for the user, by "chat/call". */
  private readonly asked = new Map<string, { answer: (decision: AiToolDecision) => void; allowed: () => boolean }>();
  /** Tool calls that run, by the same key. */
  private readonly running = new Map<string, AbortController>();
  /** What chats may use without asking until the app closes: tools of MCP servers, and reading ones of the computer. */
  private readonly allowed = new Set<string>();

  constructor(
    private readonly storage: StorageService,
    private readonly settings: AiSettingsService,
    private readonly ai: AiService,
    private readonly mcp: McpService,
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

  decide(id: string, callId: string, decision: AiToolDecision): void {
    const key = `${id}/${callId}`;
    if (decision === 'stop') {
      const running = this.running.get(key);
      if (!running) throw new NotFoundException('This call has ended.');
      running.abort();
      return;
    }
    const asked = this.asked.get(key);
    if (!asked) throw new NotFoundException('This call no longer waits for an answer.');
    asked.answer(decision);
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
        tools: [],
      };
      const turns = toTurns(this.messages(id));
      let tools: AiChatTools | undefined;
      try {
        const chosen = await this.toolsFor(id, payload, answer, emit, stop.signal);
        ({ tools } = chosen);
        const { end, ...served } = await client.chat({ system: systemPrompt(tools !== undefined, chosen.facts), turns, tools }, stop.signal, (part) => {
          if (stop.signal.aborted || !part) return;
          // What follows a tool call is a paragraph of its own.
          const text = answer.text && answer.tools.at(-1)?.position === answer.text.length ? `\n\n${part}` : part;
          answer.text += text;
          emit({ type: 'text', text });
        });
        Object.assign(answer, served);
        if (end === 'cut') answer.status = 'cut';
        if (end === 'declined') Object.assign(answer, { text: '', status: 'failed', error: 'The model declined to answer this.' });
        else if (!answer.text.trim() && !answer.tools.length) Object.assign(answer, { status: 'failed', error: 'The model sent an empty answer. Try again, or choose another model.' });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // Providers word this differently, and some only say that the request is wrong.
        const hint = turns.some((turn) => turn.images?.length) && IMAGE_PROBLEM.test(message) ? ' This chat has an image, which not every model can read. Choose another model, or ask without it.' : '';
        const toolHint = tools && !answer.tools.length && TOOL_PROBLEM.test(message) ? ' Not every model can use tools. Choose another model, or turn off the MCP servers and the work on this computer for this chat.' : '';
        if (!stop.signal.aborted) Object.assign(answer, { status: 'failed', error: message + (toolHint || hint) });
      }
      if (stop.signal.aborted) Object.assign(answer, { status: 'stopped', error: null });
      for (const call of answer.tools) if (call.status === 'asking' || call.status === 'running') call.status = 'stopped';
      this.saveAnswer(chat, answer, emit);
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.answering.delete(id);
    }
  }

  /** The tools of the chosen servers and of the computer, which run once the user allows it. */
  private async toolsFor(
    chatId: string,
    { mcpServers, computer }: Pick<SendAiChatPayload, 'mcpServers' | 'computer'>,
    answer: Pick<AiChatMessage, 'text' | 'tools'>,
    emit: (event: AiChatEvent) => void,
    signal: AbortSignal,
  ): Promise<{ tools?: AiChatTools; facts: string | null }> {
    const local = computer ? await computerTools(computer.folder) : null;
    const offered: Offered[] = (local?.tools ?? []).map((tool) => this.fromComputer(tool, `${chatId}\n${local!.folder}\n${tool.tool}`));
    if (mcpServers?.length) {
      const remote = await this.mcp.tools(mcpServers, signal).catch((error: Error) => {
        throw new Error(`${error.message}\nTo ask without it, turn the server off with the MCP button below the message.`);
      });
      offered.push(...remote.map((tool) => this.fromServer(chatId, tool)));
    }
    if (!offered.length) return { facts: null };

    const run = async (target: Offered, input: Record<string, unknown>): Promise<AiToolResult> => {
      signal.throwIfAborted();
      const call: AiChatToolCall = {
        id: randomUUID(),
        server: target.server,
        tool: target.tool,
        input: JSON.stringify(input, null, 2),
        status: 'asking',
        result: '',
        position: answer.text.length,
        ...(target.computer ? { computer: true } : {}),
      };
      const change = (patch: Partial<AiChatToolCall>) => {
        Object.assign(call, patch);
        if (!signal.aborted) emit({ type: 'tool', call: { ...call } });
      };
      answer.tools.push(call);
      const key = `${chatId}/${call.id}`;
      let about: Awaited<ReturnType<Offered['prepare']>>;
      try {
        about = await target.prepare(input);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        change({ status: 'failed', result: text });
        return { text, failed: true };
      }
      signal.throwIfAborted();
      Object.assign(call, about.shown);
      if (!about.allowed()) {
        const asked = this.ask(key, about.allowed, signal);
        change({});
        const decision = await asked;
        if (decision === 'decline') {
          change({ status: 'declined' });
          return { text: 'The user declined this call. Do not try it again.', failed: true };
        }
        if (decision === 'always' || decision === 'chat') {
          about.remember(decision);
          this.release();
        }
      }
      const stop = new AbortController();
      this.running.set(key, stop);
      change({ status: 'running' });
      try {
        const { text, failed } = await target.run(input, AbortSignal.any([signal, stop.signal]), (result) => {
          if (call.status === 'running') change({ result });
        });
        signal.throwIfAborted();
        change({ status: stop.signal.aborted ? 'stopped' : failed ? 'failed' : 'done', result: text });
        return { text, failed };
      } catch (error) {
        signal.throwIfAborted();
        const text = stop.signal.aborted ? 'The user stopped this call.' : error instanceof Error ? error.message : String(error);
        change({ status: stop.signal.aborted ? 'stopped' : 'failed', result: text });
        return { text, failed: true };
      } finally {
        this.running.delete(key);
      }
    };

    /** On the computer one after the other: a command can need what the one before it did. */
    let before: Promise<unknown> = Promise.resolve();
    const tools: AiChatTools = {
      list: offered,
      run: (name, input) => {
        const target = offered.find((tool) => tool.name === name);
        if (!target) return Promise.resolve({ text: `There is no tool named "${name}".`, failed: true });
        if (!input || typeof input !== 'object' || Array.isArray(input)) return Promise.resolve({ text: 'The input must be a JSON object.', failed: true });
        const start = () => run(target, input as Record<string, unknown>);
        if (!target.computer) return start();
        const next = before.then(start);
        before = next.catch(() => undefined);
        return next;
      },
    };
    return { tools, facts: local && computerFacts(local.folder) };
  }

  private fromServer(chatId: string, { serverId, reads, ...tool }: OfferedTool): Offered {
    // For this program or address only: another one behind the same server is asked for again.
    const { command, args, url } = this.mcp.get(serverId);
    const key = JSON.stringify([chatId, serverId, command, args, url, reads ? { reads } : tool.tool]);
    return {
      ...tool,
      computer: false,
      prepare: () =>
        Promise.resolve({
          allowed: () => this.allowed.has(key) || this.mcp.policy(serverId, tool.tool) === 'allow',
          remember: (decision) => void (decision === 'chat' ? this.allowed.add(key) : this.mcp.setPolicy(serverId, tool.tool, 'allow')),
          ...(reads ? { shown: { reads } } : {}),
        }),
      run: (input, signal) => this.mcp.call(serverId, tool.tool, input, signal),
    };
  }

  private fromComputer(tool: ComputerTool, key: string): Offered {
    return {
      ...tool,
      server: COMPUTER,
      computer: true,
      prepare: async (input) => {
        const { note, harmless } = await tool.prepare(input);
        return {
          shown: { note, always: harmless ? 'chat' : 'never' },
          // Commands and changes are asked for each time, whatever the answer says.
          allowed: () => harmless && this.allowed.has(key),
          remember: () => void (harmless && this.allowed.add(key)),
        };
      },
    };
  }

  /** Calls that were waiting for what the user has just allowed. */
  private release(): void {
    for (const { answer, allowed } of this.asked.values()) {
      try {
        if (allowed()) answer('allow');
      } catch {
        // Its server was removed meanwhile; the call fails once it is answered.
      }
    }
  }

  private ask(key: string, allowed: () => boolean, signal: AbortSignal): Promise<AiToolDecision> {
    return new Promise<AiToolDecision>((resolve, reject) => {
      const onAbort = () => reject(signal.reason as Error);
      signal.addEventListener('abort', onAbort, { once: true });
      this.asked.set(key, {
        allowed,
        answer: (decision) => {
          signal.removeEventListener('abort', onAbort);
          // Once only.
          this.asked.delete(key);
          resolve(decision);
        },
      });
    }).finally(() => this.asked.delete(key));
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
        tools: [],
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
        `INSERT INTO ai_chat_messages (id, chat_id, role, text, search_text, attachments_json, provider, model, input_tokens, output_tokens, status, error, tools_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        JSON.stringify(saved.tools),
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
  let results = '';
  for (const message of messages) {
    const text = message.role === 'user' ? [results, questionText(message)].filter(Boolean).join('\n\n') : message.text;
    results = message.role === 'assistant' ? earlierResults(message.tools) : '';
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
