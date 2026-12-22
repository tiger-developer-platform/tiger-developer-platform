import type { AiProviderId } from '@tiger-developer-platform/contracts';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

import { AI_PROVIDERS } from '../ai-providers';

const PROVIDER_IDS = AI_PROVIDERS.map((provider) => provider.id);

export class SaveAiSettingsDto {
  @IsBoolean()
  enabled!: boolean;

  @IsIn(PROVIDER_IDS)
  provider!: AiProviderId;

  @IsString()
  @MaxLength(200)
  model!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  baseUrl?: string;

  @IsBoolean()
  sendBodies!: boolean;

  @IsBoolean()
  confirmSend!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  apiKey?: string;
}

export class FixRequestDto {
  /** Description of the failed request, with secrets already hidden by the UI. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  context!: string;

  @IsIn(PROVIDER_IDS)
  provider!: AiProviderId;

  @IsString()
  @MaxLength(200)
  model!: string;
}
