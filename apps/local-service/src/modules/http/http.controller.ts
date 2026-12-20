import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { HttpSendResponse } from '@tiger-developer-platform/contracts';
import type { Response } from 'express';

import { SendHttpRequestDto } from './dto/send-request.dto';
import { HttpClientService } from './http-client.service';

@Controller('http')
export class HttpController {
  constructor(private readonly client: HttpClientService) {}

  /**
   * Sends a request and returns the response (status, headers, body, timing).
   * When the caller goes away (the user cancels, the window closes), the
   * outgoing request is aborted instead of running until its timeout.
   */
  @Post('send')
  @HttpCode(200)
  async send(@Body() request: SendHttpRequestDto, @Res({ passthrough: true }) response: Response): Promise<HttpSendResponse> {
    const cancel = new AbortController();
    const onClose = () => {
      if (!response.writableFinished) cancel.abort();
    };
    response.on('close', onClose);
    try {
      return await this.client.send(request, cancel.signal);
    } finally {
      response.off('close', onClose);
    }
  }
}
