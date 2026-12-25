import Anthropic from '@anthropic-ai/sdk';
import { HttpException } from '@nestjs/common';
import type { AiModel } from '@tiger-developer-platform/contracts';
import { fetch as undiciFetch } from 'undici';

import { type AiAnswer, type AiChatAnswer, type AiChatQuestion, type AiChatTool, type AiClient, type AiClientOptions, type AiQuestion, failures, MAX_TOOL_ROUNDS } from './ai-client';

const NAME = 'Anthropic';
const TIMEOUT_MS = 180_000;
const MAX_TOKENS = 16_000;
const CHAT_MAX_TOKENS = 64_000;

/** Models that can hand a declined request to another model on the server. */
const WITH_FALLBACK = new Set(['claude-opus-5-6', 'claude-sonnet-5-6']);

/** Claude through the official SDK. */
export class AnthropicClient implements AiClient {
  private readonly client: Anthropic;

  constructor(private readonly options: AiClientOptions) {
    const { dispatcher } = options;
    this.client = new Anthropic({
      apiKey: options.key,
      // Only the key from the settings: credentials and addresses in the environment belong to other tools.
      authToken: null,
      baseURL: options.baseUrl,
      timeout: TIMEOUT_MS,
      maxRetries: 1,
      // undici's own fetch: its dispatchers do not always work with the fetch built into Node.
      fetch: ((url: string, init: object) => undiciFetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) })) as unknown as typeof fetch,
    });
  }

  async test(): Promise<void> {
    try {
      await this.client.models.retrieve(this.options.model);
    } catch (error) {
      throw readable(error);
    }
  }

  models(): Promise<AiModel[]> {
    return Promise.resolve(this.options.provider.models);
  }

  async ask(question: AiQuestion, signal: AbortSignal): Promise<AiAnswer> {
    const { model } = this.options;
    let message: Anthropic.Beta.BetaMessage;
    try {
      message = await this.client.beta.messages.create(
        {
          model,
          max_tokens: MAX_TOKENS,
          system: question.system,
          output_config: { effort: 'medium', format: { type: 'json_schema', schema: question.schema as Record<string, unknown> } },
          messages: [{ role: 'user', content: question.user }],
          ...(WITH_FALLBACK.has(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { signal },
      );
    } catch (error) {
      throw readable(error);
    }
    if (message.stop_reason === 'refusal') throw failures.declined('Claude');
    if (message.stop_reason !== 'end_turn') throw failures.unfinished('Claude');
    // A fallback can leave blocks of the model that declined; the answer is the last text.
    const answer = message.content.findLast((block) => block.type === 'text');
    return { text: answer?.text ?? '', ...served(message) };
  }

  async chat({ system, turns, tools }: AiChatQuestion, signal: AbortSignal, onText: (text: string) => void): Promise<AiChatAnswer> {
    const messages: Anthropic.Beta.BetaMessageParam[] = turns.map(({ role, text, images }) => ({
      role,
      content: images?.length
        ? [...images.map(({ mime, data }) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: mime, data } })), { type: 'text' as const, text }]
        : text,
    }));
    const usage = { inputTokens: 0, outputTokens: 0 };
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const message = await this.stream(system, messages, tools?.list ?? [], signal, onText);
      const { model: answered, inputTokens, outputTokens } = served(message);
      usage.inputTokens += inputTokens;
      usage.outputTokens += outputTokens;
      const reason = message.stop_reason;
      if (reason !== 'tool_use' || !tools) return { end: reason === 'refusal' ? 'declined' : reason === 'end_turn' ? 'done' : 'cut', model: answered, ...usage };
      const content = sendBack(message.content);
      const calls = content.filter((block) => block.type === 'tool_use');
      const results = await Promise.all(calls.map(({ name, input }) => tools.run(name, input)));
      messages.push(
        { role: 'assistant', content: content as Anthropic.Beta.BetaContentBlockParam[] },
        { role: 'user', content: results.map(({ text, failed }, index) => ({ type: 'tool_result', tool_use_id: calls[index].id, content: text || '(empty)', is_error: failed })) },
      );
    }
    throw failures.rounds();
  }

  private async stream(system: string, messages: Anthropic.Beta.BetaMessageParam[], tools: AiChatTool[], signal: AbortSignal, onText: (text: string) => void): Promise<Anthropic.Beta.BetaMessage> {
    const { model } = this.options;
    try {
      const stream = this.client.beta.messages.stream(
        {
          model,
          max_tokens: CHAT_MAX_TOKENS,
          system,
          // Each question sends the conversation again; the part already read costs less.
          cache_control: { type: 'ephemeral' },
          output_config: { effort: 'medium' },
          messages,
          ...(tools.length ? { tools: tools.map(({ name, description, schema }) => ({ name, description, input_schema: schema as Anthropic.Beta.BetaTool.InputSchema })) } : {}),
          ...(WITH_FALLBACK.has(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        },
        { signal },
      );
      stream.on('text', onText);
      return await stream.finalMessage();
    } catch (error) {
      throw readable(error);
    }
  }
}

const served = ({ model, usage }: Anthropic.Beta.BetaMessage) => ({
  model,
  inputTokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
  outputTokens: usage.output_tokens,
});

/** SDK errors as messages; the most specific class first. */
function readable(error: unknown): HttpException {
  if (error instanceof Anthropic.AuthenticationError) return failures.key(NAME);
  if (error instanceof Anthropic.PermissionDeniedError) return failures.forbidden(NAME, error.apiMessage ?? 'permission denied');
  if (error instanceof Anthropic.NotFoundError) return failures.model(NAME);
  if (error instanceof Anthropic.RateLimitError) return failures.limit(NAME);
  if (error instanceof Anthropic.APIUserAbortError) return failures.cancelled();
  if (error instanceof Anthropic.APIConnectionTimeoutError) return failures.timeout(NAME);
  if (error instanceof Anthropic.APIConnectionError) return failures.unreachable(NAME, error.cause instanceof Error ? error.cause.message : '');
  if (error instanceof Anthropic.APIError) return failures.other(NAME, error.status, error.apiMessage ?? '');
  return failures.other(NAME, undefined, error instanceof Error ? error.message : String(error));
}

/** An answer to send with the results of its calls. The calls and thoughts of a model that declined midway are left out. */
function sendBack(content: Anthropic.Beta.BetaContentBlock[]): Anthropic.Beta.BetaContentBlock[] {
  const last = content.findLastIndex((block) => block.type === 'fallback');
  return content.filter((block, index) => index >= last || !['tool_use', 'thinking', 'redacted_thinking'].includes(block.type));
}
