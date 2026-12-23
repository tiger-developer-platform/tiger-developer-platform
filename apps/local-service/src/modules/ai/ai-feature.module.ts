import { Module } from '@nestjs/common';

import { CredentialModule } from '../../core/credentials/credential.module';
import { HttpFeatureModule } from '../http/http-feature.module';
import { AiController } from './ai.controller';
import { ChatController } from './chat/chat.controller';
import { ChatService } from './chat/chat.service';
import { AiService } from './ai.service';
import { CopilotController } from './copilot/copilot.controller';
import { CopilotRuntimeService } from './copilot/copilot-runtime.service';
import { CopilotService } from './copilot/copilot.service';
import { AiSettingsService } from './ai-settings.service';

/**
 * AI assistance with the provider and API key the user chooses. Calls go through the HTTP
 * client's proxy and trusted CAs, so it also works in restricted networks.
 */
@Module({
  imports: [CredentialModule, HttpFeatureModule],
  controllers: [AiController, ChatController, CopilotController],
  providers: [AiSettingsService, AiService, ChatService, CopilotRuntimeService, CopilotService],
})
export class AiFeatureModule {}
