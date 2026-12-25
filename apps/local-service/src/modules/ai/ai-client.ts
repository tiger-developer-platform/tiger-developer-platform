import { BadGatewayException, BadRequestException } from '@nestjs/common';
import type { AiChatImage, AiModel } from '@tiger-developer-platform/contracts';
import type { Dispatcher } from 'undici';

import type { AiConnection } from './ai-settings.service';

export interface AiAnswer {
  /** The model's text, meant to be JSON. */
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiQuestion {
  system: string;
  user: string;
  /** JSON schema of the answer. */
  schema: object;
}

export interface AiChatTurn {
  role: 'user' | 'assistant';
  text: string;
  /** Of questions only. */
  images?: AiChatImage[];
}

export interface AiChatQuestion {
  system: string;
  /** The conversation, ending with the question. Turns alternate. */
  turns: AiChatTurn[];
  /** What the model may call while it answers. */
  tools?: AiChatTools;
}

export interface AiChatTool {
  /** Letters, digits, "_" and "-", up to 64. */
  name: string;
  description: string;
  /** JSON schema of the input: an object. */
  schema: Record<string, unknown>;
}

export interface AiToolResult {
  text: string;
  failed: boolean;
}

export interface AiChatTools {
  list: AiChatTool[];
  /** Runs a call of the model, after the user allowed it. Rejects only when the answer is stopped. */
  run: (name: string, input: unknown) => Promise<AiToolResult>;
}

/** How often a model can go on with the results of its calls in one answer. */
export const MAX_TOOL_ROUNDS = 30;

export interface AiChatAnswer {
  /** "cut": the length limit was reached. After "declined" the text received so far must not be used. */
  end: 'done' | 'cut' | 'declined';
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/** One provider API. All errors are HTTP exceptions with a message the user can act on. */
export interface AiClient {
  /** Checks the key and the model with calls that cost nothing. */
  test(): Promise<void>;
  models(): Promise<AiModel[]>;
  ask(question: AiQuestion, signal: AbortSignal): Promise<AiAnswer>;
  /** Answers in a conversation, calling tools as often as the model asks; `onText` gets the text as it is written. */
  chat(question: AiChatQuestion, signal: AbortSignal, onText: (text: string) => void): Promise<AiChatAnswer>;
}

export interface AiClientOptions extends AiConnection {
  /** The HTTP client's proxy and CAs (undefined: a direct connection). */
  dispatcher: Dispatcher | undefined;
}

/** OpenSSL's words for a certificate whose issuer is not trusted. */
const UNTRUSTED = /self[- ]signed certificate|unable to (get (local )?issuer|verify the first) certificate/i;

// Messages both kinds of API share; `name` is the provider's.
export const failures = {
  key: (name: string) => new BadRequestException(`${name} did not accept the API key. Check the key.`),
  forbidden: (name: string, detail: string) => new BadRequestException(`${name} does not allow this: ${detail}`),
  model: (name: string, detail = '') => new BadRequestException(`${name} does not offer the chosen model for this key.${detail && ` ${detail}`}`),
  limit: (name: string, detail = '') =>
    new BadGatewayException(`The rate or spend limit at ${name} is reached. Check your plan, or try again later.${detail && ` (${detail})`}`),
  cancelled: () => new BadRequestException('Cancelled.'),
  timeout: (name: string) => new BadGatewayException(`${name} did not answer in time. Try again.`),
  unreachable: (name: string, cause: string) =>
    new BadGatewayException(
      UNTRUSTED.test(cause)
        ? `${name} could not be reached: its certificate is not trusted (${cause.split(';')[0]}). Company networks often inspect https traffic with their own certificate. Add the company's root CA under Certificates → Trusted CAs in the HTTP Client.`
        : `${name} could not be reached${cause && ` (${cause})`}. Check the address, the connection and the proxy settings.`,
    ),
  declined: (name: string) => new BadGatewayException(`${name} declined to analyze this request.`),
  unfinished: (name: string) => new BadGatewayException(`${name} did not finish its answer. Try again, or choose another model.`),
  rounds: () => new BadGatewayException(`The answer was ended after ${MAX_TOOL_ROUNDS} rounds of tool calls. Ask to continue if it is on the right track.`),
  other: (name: string, status: number | undefined, detail: string) =>
    new BadGatewayException(`${name} returned an error${status ? ` (${status})` : ''}: ${detail || 'no details'}`),
};
