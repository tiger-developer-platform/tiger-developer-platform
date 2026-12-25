import type { CopilotClient, CopilotSession } from '@microsoft/copilot-sdk';
import { BadRequestException, HttpException, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { AiModel, CopilotStatus } from '@tiger-developer-platform/contracts';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { HttpProxyService } from '../../http/proxy/http-proxy.service';
import { type AiAnswer, type AiChatAnswer, type AiChatQuestion, type AiChatTools, type AiClient, type AiQuestion, failures } from '../ai-client';
import { CopilotRuntimeService } from './copilot-runtime.service';

const NAME = 'GitHub Copilot';
const ANSWER_TIMEOUT_MS = 180_000;
const CHAT_TIMEOUT_MS = 15 * 60_000;
/** A call can wait for the user, who may be away. */
const CHAT_WITH_TOOLS_TIMEOUT_MS = 12 * 60 * 60_000;
/** The runtime is a process of its own; it is stopped when it has not been used for a while. */
const IDLE_MS = 5 * 60_000;

type Sdk = Pick<typeof import('@microsoft/copilot-sdk'), 'CopilotClient' | 'RuntimeConnection'>;

/**
 * Everything the SDK's "empty" mode turns off. That mode itself cannot be used:
 * it also cuts the runtime off from the OS credential store, so a sign-in could
 * only be saved in a plain file.
 */
const ISOLATED = {
  tools: { availableTools: [], manageScheduleEnabled: false },
  permissions: { onRequest: () => ({ kind: 'reject' }) },
  github: { telemetryEnabled: false },
  mcp: { oauthTokenStorage: 'in-memory', disabledServers: ['github-mcp-server'] },
  state: { skipEmbeddingRetrieval: true, embeddingCacheStorage: 'in-memory', enableCrossSessionStore: false, memory: { enabled: false } },
  instructions: { onDemandDiscovery: false, skipCustomInstructions: true },
  hooks: { enableRepositoryHooks: false },
  git: { enableHostGitOperations: false, coauthorEnabled: false },
  skills: { enabled: false, includedBuiltinSkills: [] },
  agents: { localDiscoveryOnly: true },
  experiments: { enableExperimentalMode: false },
} satisfies Partial<Parameters<CopilotClient['createSession']>[0]>;

/**
 * GitHub Copilot through its official SDK, with the user's own GitHub account.
 * The runtime is an agent that can use files and a shell; here it only answers:
 * it gets no tools, and every permission it asks for is refused.
 */
@Injectable()
export class CopilotService implements OnModuleDestroy {
  private readonly logger = new Logger(CopilotService.name);
  private running: Promise<CopilotClient> | null = null;
  /** The added CAs the running runtime was started with. */
  private roots = '';
  private uses = 0;
  private idle: NodeJS.Timeout | null = null;
  private signIn: { flowId: string; userCode: string; verificationUri: string } | null = null;
  private signInError: string | null = null;
  /** Replaced in tests. */
  loadSdk: () => Promise<Sdk> = () => import('@microsoft/copilot-sdk');

  constructor(
    private readonly runtime: CopilotRuntimeService,
    private readonly proxy: HttpProxyService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  async status(): Promise<CopilotStatus> {
    const runtime = this.runtime.status();
    const { signIn } = this;
    const status: CopilotStatus = {
      runtime,
      account: null,
      signIn: signIn && { userCode: signIn.userCode, verificationUri: signIn.verificationUri },
      error: this.signInError,
    };
    if (runtime.state !== 'ready' || signIn) return status;
    try {
      const auth = await this.use((client) => client.getAuthStatus());
      if (auth.isAuthenticated) status.account = { login: auth.login ?? 'GitHub', host: (auth.host ?? '').replace(/^https?:\/\//, '') };
    } catch (error) {
      status.error ??= readable(error).message;
    }
    return status;
  }

  /** Asks GitHub for a code the user enters there; `status` tells when the sign-in is done. */
  async startSignIn(host?: string): Promise<void> {
    await this.cancelSignIn();
    this.signInError = null;
    await this.use(async (client) => {
      const api = client.rpc.account.authenticate;
      const { flowId } = await api.begin(
        host ? { kind: 'gitHubEnterpriseCloud', host, method: 'device-code' } : { kind: 'gitHub', method: 'device-code' },
      );
      const step = await api.advance({ flowId });
      if (step.kind !== 'device-code') {
        throw new BadRequestException(`GitHub did not start the sign-in${step.kind === 'failed' ? `: ${step.message}` : '.'}`);
      }
      const signIn = { flowId, userCode: step.userCode, verificationUri: step.verificationUri };
      this.signIn = signIn;
      void this.finishSignIn(signIn);
    });
  }

  private async finishSignIn(signIn: NonNullable<CopilotService['signIn']>): Promise<void> {
    let error: string | null = null;
    try {
      const last = await this.use(async (client) => {
        for (;;) {
          const step = await client.rpc.account.authenticate.advance({ flowId: signIn.flowId });
          if (step.kind !== 'device-code') return step;
        }
      });
      if (last.kind === 'failed') error = `The sign-in failed: ${last.message}`;
      // The runtime asks before it writes a token to a plain file, which is not wanted here.
      else if (last.kind !== 'completed') error = 'The sign-in could not be saved: the OS credential store cannot be used.';
    } catch (failure) {
      error = `The sign-in failed: ${readable(failure).message}`;
    }
    // Cancelled, or replaced by a new one.
    if (this.signIn !== signIn) return;
    // The new account is picked up at the start of the runtime.
    await this.stop();
    this.signInError = error;
    this.signIn = null;
  }

  async cancelSignIn(): Promise<void> {
    const { signIn } = this;
    this.signIn = null;
    if (signIn) await this.use((client) => client.rpc.account.authenticate.cancel({ flowId: signIn.flowId })).catch(() => undefined);
  }

  async signOut(): Promise<void> {
    this.signInError = null;
    const removed = await this.use((client) => client.rpc.account.logoutCurrent()).catch(() => false);
    await this.stop();
    if (!removed) throw new BadRequestException('This account was signed in by another program, such as the GitHub CLI. Sign out there.');
  }

  async removeRuntime(): Promise<void> {
    await this.cancelSignIn();
    await this.stop();
    await this.runtime.remove();
  }

  client(model: string): AiClient {
    return {
      models: () => this.models(),
      test: async () => {
        if (!model) throw new BadRequestException('Choose a model first.');
        if (!(await this.models()).some((item) => item.id === model)) throw failures.model(NAME);
      },
      ask: (question, signal) => this.ask(model, question, signal),
      chat: (question, signal, onText) => this.chat(model, question, signal, onText),
    };
  }

  private async models(): Promise<AiModel[]> {
    try {
      const models = await this.use((client) => client.listModels());
      // The organization can turn models off.
      return models.filter((model) => model.policy?.state !== 'disabled').map(({ id, name }) => ({ id, label: name || id, hint: '' }));
    } catch (error) {
      throw readable(error);
    }
  }

  private ask(model: string, question: AiQuestion, signal: AbortSignal): Promise<AiAnswer> {
    const system = `${question.system}\n\nAnswer with one JSON object and nothing else. It must match this JSON schema:\n${JSON.stringify(question.schema)}`;
    return this.inSession({ model, system, streaming: false }, signal, (session) => this.answer(session, model, question, signal));
  }

  private chat(model: string, { system, turns, tools }: AiChatQuestion, signal: AbortSignal, onText: (text: string) => void): Promise<AiChatAnswer> {
    // Sessions are deleted after each answer, so the conversation goes along as text.
    const question = turns.at(-1)?.text ?? '';
    const earlier = turns.slice(0, -1).map(({ role, text }) => `<${role}>\n${text}\n</${role}>`);
    const prompt = earlier.length ? `<conversation_so_far>\n${earlier.join('\n')}\n</conversation_so_far>\n\n${question}` : question;
    const attachments = turns.flatMap((turn) => turn.images ?? []).map(({ mime, data }) => ({ type: 'blob' as const, data, mimeType: mime }));
    return this.inSession({ model, system, streaming: true, tools }, signal, async (session) => {
      const usage = this.countUsage(session, model);
      let streamed = false;
      session.on('assistant.message_delta', ({ data }) => {
        if (!data.deltaContent) return;
        streamed = true;
        onText(data.deltaContent);
      });
      const message = await session.sendAndWait({ prompt, ...(attachments.length ? { attachments } : {}) }, tools ? CHAT_WITH_TOOLS_TIMEOUT_MS : CHAT_TIMEOUT_MS);
      if (!streamed && message?.data.content) onText(message.data.content);
      return { end: 'done', ...usage };
    });
  }

  /** Runs `action` in a new session, which ends with the signal and is deleted afterwards. */
  private async inSession<T>(
    { model, system, streaming, tools }: { model: string; system: string; streaming: boolean; tools?: AiChatTools },
    signal: AbortSignal,
    action: (session: CopilotSession) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.use(async (client) => {
        const session = await client.createSession({ ...ISOLATED, ...(tools ? { tools: { ...ISOLATED.tools, ...ownTools(tools) } } : {}), model, events: { streaming }, systemMessage: { mode: 'replace', content: system } });
        const onAbort = () => void session.abort().catch(() => undefined);
        signal.addEventListener('abort', onAbort);
        try {
          await session.rpc.options.update({ plugins: { installed: [] } });
          signal.throwIfAborted();
          const result = await action(session);
          signal.throwIfAborted();
          return result;
        } finally {
          signal.removeEventListener('abort', onAbort);
          // The runtime keeps conversations on disk otherwise.
          await client.deleteSession(session.sessionId).catch((error: unknown) => this.logger.warn(`A Copilot session was not deleted: ${String(error)}`));
        }
      });
    } catch (error) {
      if (signal.aborted) throw failures.cancelled();
      throw readable(error);
    }
  }

  /** The session's model and tokens, kept up to date. */
  private countUsage(session: CopilotSession, model: string) {
    const usage = { model, inputTokens: 0, outputTokens: 0 };
    session.on('assistant.usage', ({ data }) => {
      usage.model = data.model || usage.model;
      usage.inputTokens += data.inputTokens ?? 0;
      usage.outputTokens += data.outputTokens ?? 0;
    });
    return usage;
  }

  private async answer(session: CopilotSession, model: string, question: AiQuestion, signal: AbortSignal): Promise<AiAnswer> {
    const usage = this.countUsage(session, model);
    const send = (options: { responseSchema?: Record<string, unknown> }) => session.sendAndWait({ prompt: question.user, ...options }, ANSWER_TIMEOUT_MS);
    const message = await send({ responseSchema: question.schema as Record<string, unknown> }).catch((error: unknown) => {
      // Not every model supports a schema; the system message has it too.
      if (signal.aborted || !/schema|response_?format|structured output/i.test(String(error))) throw error;
      return send({});
    });
    return { text: message?.data.content ?? '', ...usage };
  }

  /** Runs `action` with the runtime, which is started when needed. */
  private async use<T>(action: (client: CopilotClient) => Promise<T>): Promise<T> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.uses++;
    // It reads the CAs at its start only.
    if (this.running && this.uses === 1 && this.roots !== this.proxy.addedRoots().join('\n')) await this.stop();
    const running = (this.running ??= this.start());
    try {
      let client: CopilotClient;
      try {
        client = await running;
      } catch (error) {
        if (this.running === running) this.running = null;
        throw error;
      }
      try {
        return await action(client);
      } catch (error) {
        // After a crash the next call starts it anew.
        if (this.running === running && !(await responds(client))) await this.stop();
        throw error;
      }
    } finally {
      if (--this.uses === 0 && this.running !== null) {
        this.idle = setTimeout(() => void this.stop(), IDLE_MS);
        this.idle.unref();
      }
    }
  }

  private async start(): Promise<CopilotClient> {
    const program = this.runtime.executable();
    if (!program) {
      throw new BadRequestException(
        this.runtime.outdated()
          ? 'This version of the app needs a newer GitHub Copilot component. Update it in the AI settings.'
          : 'Download the GitHub Copilot component in the AI settings first.',
      );
    }
    const { CopilotClient, RuntimeConnection } = await this.loadSdk();
    const data = path.join(this.runtime.folder, 'data');
    fs.mkdirSync(data, { recursive: true });
    const client = new CopilotClient({
      // Each session turns off what this mode allows (see ISOLATED).
      mode: 'coding-agent',
      observability: { logLevel: 'none' },
      runtime: RuntimeConnection.forSpawnedStdio({ path: program, baseDirectory: data, workingDirectory: data, env: this.environment(data) }),
      github: { useLoggedInUser: true },
      network: {
        scope: 'runtime',
        resolveProxy: ({ url }) => Promise.resolve(this.proxyFor(url)),
        authenticateBasic: ({ previousRejected }) => Promise.resolve(previousRejected ? undefined : (this.proxy.credentials() ?? undefined)),
      },
    });
    await client.start();
    return client;
  }

  /** The user's CAs reach the runtime in a file, as it has no access to the app's settings. */
  private environment(data: string): Record<string, string | undefined> {
    const env = runtimeEnvironment(process.env);
    const roots = this.proxy.addedRoots();
    this.roots = roots.join('\n');
    if (!roots.length) return env;
    const own = env.NODE_EXTRA_CA_CERTS;
    if (own && fs.existsSync(own)) roots.push(fs.readFileSync(own, 'utf8'));
    const file = path.join(data, 'trusted-cas.pem');
    fs.writeFileSync(file, roots.join('\n'));
    return { ...env, NODE_EXTRA_CA_CERTS: file };
  }

  private async stop(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const { running } = this;
    this.running = null;
    const client = await running?.catch(() => null);
    if (client) await client.stop().catch(() => client.forceStop().catch(() => undefined));
  }

  /** The HTTP client's proxy as a PAC answer; undefined: the system's own settings. */
  private proxyFor(url: string): string | undefined {
    if (!this.proxy.get().enabled) return undefined;
    const proxy = this.proxy.proxyFor(url);
    if (!proxy) return 'DIRECT';
    const { protocol, hostname, port } = new URL(proxy);
    return protocol === 'https:' ? `HTTPS ${hostname}:${port || 443}` : `PROXY ${hostname}:${port || 80}`;
  }
}

/** Only the chat's tools. The app asks the user before each call, so the runtime does not. */
const ownTools = ({ list, run }: AiChatTools) => ({
  availableTools: list.map(({ name }) => `custom:${name}`),
  definitions: list.map(({ name, description, schema }) => ({
    name,
    description,
    parameters: schema,
    skipPermission: true,
    defer: 'never' as const,
    handler: async (input: unknown) => {
      const { text, failed } = await run(name, input);
      return { textResultForLlm: text || '(empty)', resultType: failed ? ('failure' as const) : ('success' as const) };
    },
  })),
});

const responds = (client: CopilotClient) =>
  Promise.race([client.ping().then(() => true, () => false), delay(3000, false, { ref: false })]);

/** Without the app's own variables, and without tokens and settings meant for other tools. */
export function runtimeEnvironment(source: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const env = Object.fromEntries(
    Object.entries(source).filter(([name]) => name === 'NODE_EXTRA_CA_CERTS' || !/^(TIGER_|ELECTRON_|NODE_|GH_|GITHUB_|COPILOT_|.*(TOKEN|SECRET|PASSWORD|API_KEY)$)/i.test(name)),
  );
  return { ...env, COPILOT_TELEMETRY_DISABLED: 'true' };
}

/** The runtime puts a failed HTTP call into its message as JSON; only the status and the server's own text are of use. */
export function plainMessage(message: string): string {
  const start = message.indexOf('{"kind"');
  if (start < 0) return message;
  try {
    const { status, statusText, body, message: text } = JSON.parse(message.slice(start)) as Record<string, unknown>;
    let answer: unknown = body;
    try {
      const parsed = JSON.parse(String(body)) as { message?: unknown; error?: { message?: unknown } };
      answer = parsed.message ?? parsed.error?.message;
    } catch {
      // Not JSON: shown as it is.
    }
    return status ? [status, answer || statusText].filter(Boolean).join(' ') : typeof text === 'string' ? text : 'unexpected answer';
  } catch {
    return message.slice(0, start).trim();
  }
}

function readable(error: unknown): HttpException {
  if (error instanceof HttpException) return error;
  const message = plainMessage(error instanceof Error ? error.message : String(error)).slice(0, 400);
  if (/not (signed in|authenticated)|authenticate first/i.test(message)) return new BadRequestException('Sign in to GitHub in the AI settings first.');
  if (/timeout|timed out/i.test(message)) return failures.timeout(NAME);
  if (/quota|rate.?limit|\b429\b|\b402\b|credits/i.test(message)) return failures.limit(NAME, message);
  if (/\b403\b|forbidden|polic|not (enabled|authorized|entitled)|access denied|subscription/i.test(message)) {
    return failures.forbidden(NAME, `${message} The account needs a Copilot plan, and an organization must allow the Copilot CLI in its policies.`);
  }
  return failures.other(NAME, undefined, message);
}
