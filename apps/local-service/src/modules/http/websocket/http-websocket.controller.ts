import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import type { HttpWebSocketEvent } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { WebSocketCloseDto, WebSocketConnectDto, WebSocketMessageDto } from '../dto/websocket.dto';
import { HttpWebSocketService } from './http-websocket.service';

@Controller('http/websocket')
export class HttpWebSocketController {
  constructor(private readonly websockets: HttpWebSocketService) {}

  /**
   * Opens a connection. The response is an NDJSON stream of its events (the
   * first is `open` with the connection id) and ends when it closes; the
   * connection closes when the app stops reading.
   */
  @Post()
  async connect(@Body() dto: WebSocketConnectDto, @Res() res: Response): Promise<void> {
    const stop = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) stop.abort();
    });
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const emit = (event: HttpWebSocketEvent) => {
      if (!res.destroyed && !res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
    };
    try {
      await this.websockets.connect(dto, emit, stop.signal);
    } catch (error) {
      // Errors before the connection starts (bad address, OAuth) end the stream as an error and a close.
      emit({ type: 'error', message: error instanceof Error ? error.message : String(error), at: Date.now() });
      emit({ type: 'close', code: 1006, reason: '', at: Date.now() });
    } finally {
      if (!res.writableEnded) res.end();
    }
  }

  @Post(':id/send')
  @HttpCode(204)
  send(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WebSocketMessageDto): void {
    this.websockets.send(id, dto);
  }

  @Post(':id/close')
  @HttpCode(204)
  close(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WebSocketCloseDto): void {
    this.websockets.close(id, dto.code, dto.reason);
  }
}
