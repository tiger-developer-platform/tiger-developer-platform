import { BadRequestException, HttpException } from '@nestjs/common';
import type { AiModel } from '@tiger-developer-platform/contracts';
import { fetch as undiciFetch } from 'undici';

import { type AiAnswer, type AiClient, type AiClientOptions, type AiQuestion, failures } from './ai-client';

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

  private format(format: (typeof FORMATS)[number], schema: object): Json {
    if (format === 'none') return {};
    return {
      response_format: format === 'schema' ? { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } } : { type: 'json_object' },
      // OpenRouter otherwise picks servers that ignore the format.
      ...(this.options.provider.id === 'openrouter' ? { provider: { require_parameters: true } } : {}),
    };
  }

  private async call(path: string, body: object | null, signal: AbortSignal): Promise<unknown> {
    const { baseUrl, key, dispatcher } = this.options;
    const response = await undiciFetch(`${baseUrl}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: `Bearer ${key}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      // The report goes only to the address in the settings.
      redirect: 'error',
      signal,
      ...(dispatcher ? { dispatcher } : {}),
    });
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
      throw new ApiError(status, (key ? error.replaceAll(key, '•••') : error).slice(0, 300));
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
