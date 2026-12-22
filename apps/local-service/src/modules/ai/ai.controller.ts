import { Body, Controller, Get, HttpCode, Post, Put, Res } from '@nestjs/common';
import type { AiModel, AiRequestFix, AiSettings } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { AiService } from './ai.service';
import { AiSettingsService } from './ai-settings.service';
import { FixRequestDto, SaveAiSettingsDto } from './dto/ai.dto';

@Controller('ai')
export class AiController {
  constructor(
    private readonly settings: AiSettingsService,
    private readonly ai: AiService,
  ) {}

  @Get('settings')
  get(): AiSettings {
    return this.settings.get();
  }

  @Put('settings')
  save(@Body() payload: SaveAiSettingsDto): AiSettings {
    return this.settings.save(payload);
  }

  /** Tries the settings as typed, without saving them. */
  @Post('test')
  @HttpCode(204)
  async test(@Body() payload: SaveAiSettingsDto): Promise<void> {
    await this.ai.test(payload);
  }

  /** The models of the provider as typed, without saving anything. */
  @Post('models')
  @HttpCode(200)
  models(@Body() payload: SaveAiSettingsDto): Promise<AiModel[]> {
    return this.ai.models(payload);
  }

  /** Explains a failed request and proposes changes; stops when the caller goes away. */
  @Post('fix-request')
  @HttpCode(200)
  async fixRequest(@Body() payload: FixRequestDto, @Res({ passthrough: true }) response: Response): Promise<AiRequestFix> {
    const cancel = new AbortController();
    const onClose = () => {
      if (!response.writableFinished) cancel.abort();
    };
    response.on('close', onClose);
    try {
      return await this.ai.fixRequest(payload, cancel.signal);
    } finally {
      response.off('close', onClose);
    }
  }
}
