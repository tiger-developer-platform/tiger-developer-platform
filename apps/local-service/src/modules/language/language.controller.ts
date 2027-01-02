import { Body, Controller, Get, HttpCode, ParseUUIDPipe, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { LanguageServerType, LanguageSource } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { TokenRequired } from '../../core/auth/token-required.guard';
import { LanguageMessagesDto, LanguageServerDto, LanguageSourceDto, WindowServerDto } from './language.dto';
import { LanguageService } from './language.service';

@Controller('language')
@UseGuards(TokenRequired)
export class LanguageController {
  constructor(private readonly language: LanguageService) {}

  @Get('types')
  types(): LanguageServerType[] {
    return this.language.types();
  }

  /** What the servers say to one window, as an NDJSON stream that stays open. */
  @Get('events')
  events(@Query('window', ParseUUIDPipe) window: string, @Res() res: Response): void {
    const stop = this.language.watch(window, {
      send: (event) => {
        if (!res.headersSent) {
          res.status(200);
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
        }
        res.write(`${JSON.stringify(event)}\n`);
      },
      end: () => res.end(),
    });
    res.on('close', stop);
  }

  @Post('connect')
  @HttpCode(200)
  connect(@Body() { window, ...server }: WindowServerDto): Promise<{ rootUri: string }> {
    return this.language.connect(window, server);
  }

  @Post('messages')
  @HttpCode(204)
  receive(@Body() { window, messages, ...server }: LanguageMessagesDto): void {
    this.language.receive(window, server, messages);
  }

  @Post('disconnect')
  @HttpCode(204)
  disconnect(@Body() { window, ...server }: WindowServerDto): Promise<void> {
    return this.language.disconnect(window, server);
  }

  @Post('restart')
  @HttpCode(204)
  restart(@Body() server: LanguageServerDto): Promise<void> {
    return this.language.restart(server);
  }

  /** Code outside of the project, where a definition is. */
  @Post('source')
  @HttpCode(200)
  source(@Body() { uri, ...server }: LanguageSourceDto): Promise<LanguageSource> {
    return this.language.source(server, uri);
  }
}
