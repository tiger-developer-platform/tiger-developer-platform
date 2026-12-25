import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { AiChat, AiChatDetail, AiChatEvent } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { DecideToolDto, RenameChatDto, SendChatDto } from './chat.dto';
import { ChatService } from './chat.service';

@Controller('ai/chats')
export class ChatController {
  constructor(private readonly chats: ChatService) {}

  /** The chats, last used first; with `q` those that have the text in their title or messages. */
  @Get()
  list(@Query('q') query?: string): AiChat[] {
    return this.chats.list(typeof query === 'string' ? query : '');
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): AiChatDetail {
    return this.chats.get(id);
  }

  @Patch(':id')
  rename(@Param('id', ParseUUIDPipe) id: string, @Body() body: RenameChatDto): AiChat {
    return this.chats.rename(id, body.title);
  }

  @Delete(':id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): void {
    this.chats.delete(id);
  }

  /** Ends the answer being written; its stream still sends the saved answer. */
  @Post(':id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string): void {
    this.chats.stop(id);
  }

  /** The user's answer to a tool call that waits for it. */
  @Post(':id/tools/:callId')
  @HttpCode(204)
  decide(@Param('id', ParseUUIDPipe) id: string, @Param('callId', ParseUUIDPipe) callId: string, @Body() body: DecideToolDto): void {
    this.chats.decide(id, callId, body.decision);
  }

  /** Answers as an NDJSON stream; the answer stops when the caller goes away. */
  @Post(':id/messages')
  async send(@Param('id', ParseUUIDPipe) id: string, @Body() body: SendChatDto, @Res() res: Response): Promise<void> {
    const stop = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) stop.abort();
    });
    const emit = (event: AiChatEvent) => {
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        res.status(200);
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
      }
      res.write(`${JSON.stringify(event)}\n`);
    };
    await this.chats.send(id, body, emit, stop.signal);
    if (!res.writableEnded) res.end();
  }
}
