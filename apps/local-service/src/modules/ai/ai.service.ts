import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import type { AiFixRequestPayload, AiModel, AiRequestFix, SaveAiSettingsPayload } from '@tiger-developer-platform/contracts';

import { HttpProxyService } from '../http/proxy/http-proxy.service';
import type { AiClient } from './ai-client';
import { type AiConnection, AiSettingsService } from './ai-settings.service';
import { CopilotService } from './copilot/copilot.service';
import { AnthropicClient } from './anthropic-client';
import { OpenAiClient } from './openai-client';
import { FIX_SCHEMA, FIX_SYSTEM_PROMPT, parseFix } from './request-fix';

/** Calls the AI provider the user chose, with the user's own key. */
@Injectable()
export class AiService {
  constructor(
    private readonly settings: AiSettingsService,
    private readonly proxy: HttpProxyService,
    private readonly copilot: CopilotService,
  ) {}

  private client(connection: AiConnection): AiClient {
    const { provider } = connection;
    if (provider.id === 'copilot') return this.copilot.client(connection.model);
    if (provider.needsKey && !connection.key) throw new BadRequestException('Enter an API key first.');
    if (!connection.baseUrl) throw new BadRequestException('Enter the address of the API first.');
    const options = {
      ...connection,
      // For tests: another server in place of the provider's.
      baseUrl: (!provider.editableUrl && process.env.TIGER_AI_BASE_URL) || connection.baseUrl,
      dispatcher: this.proxy.dispatcher(false),
    };
    return provider.id === 'anthropic' ? new AnthropicClient(options) : new OpenAiClient(options);
  }

  /** Checks the settings as typed, without saving them. */
  async test(typed: SaveAiSettingsPayload): Promise<void> {
    await this.client(this.settings.connection(typed)).test();
  }

  /** The models the provider offers for the typed or saved key. */
  async models(typed: SaveAiSettingsPayload): Promise<AiModel[]> {
    return this.client(this.settings.connection(typed)).models();
  }

  async fixRequest({ context, provider, model }: AiFixRequestPayload, signal: AbortSignal): Promise<AiRequestFix> {
    if (!this.settings.get().ready) throw new BadRequestException('AI assistance is not set up. Turn it on in Settings.');
    const connection = this.settings.connection();
    if (connection.provider.id !== provider || connection.model !== model) {
      throw new BadRequestException('The AI settings changed after this analysis was prepared. Start it again.');
    }
    const { text, ...answer } = await this.client(connection).ask({ system: FIX_SYSTEM_PROMPT, user: context, schema: FIX_SCHEMA }, signal);
    try {
      return { ...parseFix(text), ...answer };
    } catch {
      throw new BadGatewayException('The answer of the model could not be read. Try again, or choose another model.');
    }
  }
}
