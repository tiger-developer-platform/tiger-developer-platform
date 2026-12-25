import { BadRequestException, HttpException } from '@nestjs/common';
import type { AiModel } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';
import { fetch as undiciFetch, type Response } from 'undici';

import { type AiAnswer, type AiChatAnswer, type AiChatQuestion, type AiClient, type AiClientOptions, type AiQuestion, type AiToolResult, failures, MAX_TOOL_ROUNDS } from './ai-client';

/** Below undici's own limit of 300 s for the first byte; local models can take minutes. */
const TIMEOUT_MS = 290_000;
const LIST_TIMEOUT_MS = 20_000;

/** Models in a provider's list that do not answer chats. Only hidden from the list: their name can still be typed. */
const NOT_CHAT =
  /embed|whisper|tts|speech|audio|realtime|transcri|dall-e|image|imagen|veo|sora|video|lyria|moderation|guard|rerank|ocr|babbage|davinci|-live-|\baqa\b/i;

/** How the answer's shape is asked for, from strict to none. */
const FORMATS = ['schema', 'object', 'none'] as const;

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const count = (value: unknown) => (typeof value === 'number' ? value : 0);

interface ToolCall extends Json {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** An error answer of the API. */
class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Any provider with the OpenAI chat completions API. */
export class OpenAiClient implements AiClient {
  constructor(private readonly options: AiClientOptions) {}

  private get name() {
    return this.options.provider.label;
  }

  async test(): Promise<void> {
    const { model, provider } = this.options;
    if (!model) throw new BadRequestException('Choose a model first.');
    if (provider.keyCheckPath) await this.call(provider.keyCheckPath, null, AbortSignal.timeout(LIST_TIMEOUT_MS)).catch((error) => this.fail(error));
    if (!(await this.list()).some((item) => item.id === model)) throw failures.model(this.name);
  }

  async models(): Promise<AiModel[]> {
    return (await this.list()).filter((model) => !NOT_CHAT.test(model.id));
  }

  /** The provider's models, newest first when it says when they were made. */
  private async list(): Promise<AiModel[]> {
    let answer: unknown;
    try {
      answer = await this.call('/models', null, AbortSignal.timeout(LIST_TIMEOUT_MS));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        throw new BadRequestException(`${this.name} has no list of models at this address. Check the address (it often ends with /v1).`);
      }
      return this.fail(error);
    }
    const items = Array.isArray(answer) ? answer : record(answer).data;
    if (!Array.isArray(items)) throw new BadRequestException(`The list of models from ${this.name} could not be read. Check the address.`);
    return items
      .map(record)
      .sort((a, b) => count(b.created) - count(a.created) || text(a.id).localeCompare(text(b.id)))
      .flatMap((item) => {
        // Gemini lists "models/<id>" and takes the bare id.
        const id = text(item.id).replace(/^models\//, '');
        return id ? [{ id, label: text(item.name) || text(item.display_name) || id, hint: '' }] : [];
      });
  }

  async ask(question: AiQuestion, signal: AbortSignal): Promise<AiAnswer> {
    const { model, provider } = this.options;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
    const body = {
      model,
      messages: [
        // Not every server passes the schema on to the model or enforces it.
        {
          role: 'system',
          content: `${question.system}\n\nAnswer with one JSON object and nothing else. It must match this JSON schema:\n${JSON.stringify(question.schema)}`,
        },
        { role: 'user', content: question.user },
      ],
    };
    let answer: Json | null = null;
    for (const format of FORMATS.slice(FORMATS.indexOf(provider.output))) {
      try {
        answer = record(await this.call('/chat/completions', { ...body, ...this.format(format, question.schema) }, limit));
        break;
      } catch (error) {
        // Support for structured output differs by model: ask again with less of it.
        if (format !== 'none' && error instanceof ApiError && refusesFormat(error)) continue;
        return this.fail(error, signal);
      }
    }

    const choice = record((answer?.choices as unknown[] | undefined)?.[0]);
    const message = record(choice.message);
    if (text(message.refusal) || choice.finish_reason === 'content_filter') throw failures.declined(this.name);
    if (choice.finish_reason === 'length') throw failures.unfinished(this.name);
    const usage = record(answer?.usage);
    return {
      text: contentText(message.content),
      model: text(answer?.model) || model,
      inputTokens: count(usage.prompt_tokens),
      outputTokens: count(usage.completion_tokens),
    };
  }

  async chat({ system, turns, tools }: AiChatQuestion, signal: AbortSignal, onText: (text: string) => void): Promise<AiChatAnswer> {
    const messages: Json[] = [
      { role: 'system', content: system },
      ...turns.map(({ role, text: content, images }) => ({
        role,
        // Plain text where possible: not every server takes a list of parts.
        content: images?.length
          ? [...images.map(({ mime, data }) => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } })), { type: 'text', text: content }]
          : content,
      })),
    ];
    const list = tools?.list.map(({ name, description, schema }) => ({ type: 'function', function: { name, description, parameters: schema } })) ?? [];
    const usage = { inputTokens: 0, outputTokens: 0 };
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const { calls, reply, ...answer } = await this.round({ messages, ...(list.length ? { tools: list } : {}) }, signal, onText);
      usage.inputTokens += answer.inputTokens;
      usage.outputTokens += answer.outputTokens;
      if (!calls.length || !tools || answer.end !== 'done') return { ...answer, ...usage };
      const results = await Promise.all(calls.map((call) => runCall(call, tools.run)));
      messages.push({ role: 'assistant', ...reply, tool_calls: calls }, ...results.map(({ text: content }, index) => ({ role: 'tool', tool_call_id: calls[index].id, content: content || '(empty)' })));
    }
    throw failures.rounds();
  }

  /** One answer of the model: text, calls of tools, or both. */
  private async round(question: Json, signal: AbortSignal, onText: (text: string) => void): Promise<AiChatAnswer & { calls: ToolCall[]; reply: Json }> {
    const { model, provider } = this.options;
    const body = { model, ...question, stream: true };
    const answer: AiChatAnswer = { end: 'done', model, inputTokens: 0, outputTokens: 0 };
    const calls: ToolCall[] = [];
    let said = '';
    let reasoning = '';
    const details: unknown[] = [];
    // Long answers are fine as long as something keeps coming.
    const silence = new AbortController();
    const timer = setTimeout(() => silence.abort(new DOMException('', 'TimeoutError')), TIMEOUT_MS);
    const limit = AbortSignal.any([signal, silence.signal]);

    let finished = false;
    const read = (data: Json) => {
      timer.refresh();
      const choice = record((data.choices as unknown[] | undefined)?.[0]);
      const problem = errorText(data);
      if (problem && !data.choices) throw new ApiError(Number(record(data.error).code) || 502, this.safe(problem));
      // A complete answer has a message, a streamed one deltas.
      const message = record(choice.delta ?? choice.message);
      const part = contentText(message.content);
      if (part) onText(part);
      said += part;
      reasoning += text(message.reasoning_content);
      if (Array.isArray(message.reasoning_details)) details.push(...(message.reasoning_details as unknown[]));
      if (Array.isArray(message.tool_calls)) for (const piece of message.tool_calls) addCallPiece(calls, record(piece));
      const reason = text(choice.finish_reason);
      if (reason) finished = true;
      if (reason === 'content_filter' || text(message.refusal)) answer.end = 'declined';
      else if (reason === 'length') answer.end = 'cut';
      answer.model = text(data.model) || answer.model;
      const usage = record(data.usage);
      answer.inputTokens = count(usage.prompt_tokens) || answer.inputTokens;
      answer.outputTokens = count(usage.completion_tokens) || answer.outputTokens;
    };
    try {
      const open = async (options: Json) => {
        const response = await this.send('/chat/completions', { ...body, ...options }, limit);
        if (!response.ok) await this.parse(response);
        return response;
      };
      const response = await open({ stream_options: { include_usage: true } }).catch((error: unknown) => {
        // Only for the token count, and not known everywhere.
        if (error instanceof ApiError && [400, 422].includes(error.status) && /stream_options|include_usage|extra/i.test(error.message)) return open({});
        throw error;
      });
      if (!response.headers.get('content-type')?.includes('text/event-stream')) read(record(await this.parse(response)));
      else {
        for await (const data of serverEvents(response)) {
          if (data === '[DONE]') {
            finished = true;
            break;
          }
          read(record(JSON.parse(data)));
        }
      }
      if (!finished) throw failures.unfinished(this.name);
      // These two want the model's reasoning back with its calls.
      const reply = { content: said || null, ...(provider.id === 'deepseek' ? { reasoning_content: reasoning } : {}), ...(provider.id === 'openrouter' && details.length ? { reasoning_details: details } : {}) };
      return { ...answer, calls: calls.filter(Boolean), reply };
    } catch (error) {
      return this.fail(error, signal);
    } finally {
      clearTimeout(timer);
    }
  }

  private format(format: (typeof FORMATS)[number], schema: object): Json {
    if (format === 'none') return {};
    return {
      response_format: format === 'schema' ? { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } : { type: 'json_object' },
      // OpenRouter otherwise picks servers that ignore the format.
      ...(this.options.provider.id === 'openrouter' ? { provider: { require_parameters: true } } : {}),
    };
  }

  private async call(path: string, body: object | null, signal: AbortSignal): Promise<unknown> {
    return this.parse(await this.send(path, body, signal));
  }

  private send(path: string, body: object | null, signal: AbortSignal): Promise<Response> {
    const { baseUrl, key, dispatcher } = this.options;
    return undiciFetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      // The report goes only to the address in the settings.
      redirect: 'error',
      signal,
      ...(dispatcher ? { dispatcher } : {}),
    });
  }

  /** An error text without the key, which some servers repeat. */
  private safe(message: string): string {
    const { key } = this.options;
    return (key ? message.replaceAll(key, '•••') : message).slice(0, 300);
  }

  /** The JSON of an answer; throws an ApiError for error answers. */
  private async parse(response: Response): Promise<unknown> {
    const raw = await response.text();
    let data: unknown = null;
    try {
      data = JSON.parse(raw);
    } catch {
      // Not JSON: an error page, or not an API.
    }
    // Some servers answer 200 with an error in it.
    const error = errorText(data);
    if (!response.ok || (error && !record(data).choices)) {
      const status = response.ok ? Number(record(record(data).error).code) || 502 : response.status;
      throw new ApiError(status, this.safe(error));
    }
    if (data === null) throw new ApiError(response.status, 'the answer is not JSON. Check the address.');
    return data;
  }

  /** Throws `error` as a message the user can act on. */
  private fail(error: unknown, signal?: AbortSignal): never {
    if (error instanceof HttpException) throw error;
    if (signal?.aborted) throw failures.cancelled();
    if (error instanceof ApiError) {
      const { status, message } = error;
      // Gemini and xAI answer 400 to a wrong key.
      if (status === 401 || (status === 400 && /api[ _]?key/i.test(message))) throw failures.key(this.name);
      if (status === 403) throw failures.forbidden(this.name, message || 'permission denied');
      if (status === 404) throw failures.model(this.name, message);
      if (status === 402 || status === 429) throw failures.limit(this.name, message);
      throw failures.other(this.name, status, message);
    }
    if (error instanceof Error && error.name === 'TimeoutError') throw failures.timeout(this.name);
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    throw failures.unreachable(this.name, cause instanceof Error ? cause.message || text((cause as NodeJS.ErrnoException).code) : String(cause));
  }
}

/** Adds a streamed piece to the call it belongs to. Fields such as Gemini's signatures are kept and sent back. */
function addCallPiece(calls: ToolCall[], piece: Json): void {
  const { index, id, function: part, type: _type, ...more } = piece;
  // Not every server numbers its calls.
  const at = typeof index === 'number' ? index : id && calls.at(-1)?.id !== id ? calls.length : Math.max(0, calls.length - 1);
  const call = (calls[at] ??= { id: text(id) || randomUUID(), type: 'function', function: { name: '', arguments: '' } });
  const { name, arguments: input } = record(part);
  if (!call.function.name) call.function.name = text(name);
  call.function.arguments += typeof input === 'string' ? input : input ? JSON.stringify(input) : '';
  Object.assign(call, more);
}

function runCall({ function: { name, arguments: json } }: ToolCall, run: (name: string, input: unknown) => Promise<AiToolResult>): Promise<AiToolResult> {
  let input: unknown;
  try {
    input = json.trim() ? JSON.parse(json) : {};
  } catch {
    return Promise.resolve({ text: 'The input is not valid JSON.', failed: true });
  }
  return run(name, input);
}

/** The data of each server-sent event. */
async function* serverEvents(response: Response): AsyncGenerator<string> {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  const dataOf = (line: string) => (line.startsWith('data:') ? line.slice(5).trim() : '');
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    const lines = buffer.split(/\r\n|\n|\r(?!$)/);
    buffer = lines.pop() ?? '';
    for (const line of lines) if (dataOf(line)) yield dataOf(line);
  }
  if (dataOf(buffer)) yield dataOf(buffer);
}

const refusesFormat = ({ status, message }: ApiError) =>
  [400, 404, 422].includes(status) && /response_?format|json|schema|structured|requested parameters/i.test(message);

/** The message in an error answer; providers put it in different places. */
function errorText(data: unknown): string {
  const body = record(Array.isArray(data) ? data[0] : data);
  const { error, detail } = body;
  return text(record(error).message) || text(error) || text(body.message) || text(detail) || (detail ? JSON.stringify(detail) : '');
}

/** The text of a message; some reasoning models send a list of parts. */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return text(content);
  return content
    .map(record)
    .filter((part) => part.type === 'text')
    .map((part) => text(part.text))
    .join('');
}
