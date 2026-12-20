import { BadRequestException, Body, Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import type { HttpOAuthAuthorization, HttpOAuthTokenStatus } from '@tiger-developer-platform/contracts';

import { HttpOAuthRequestDto, MoveOAuthTokenDto, OAUTH_OWNER } from '../dto/oauth.dto';
import { OAuthService } from './oauth.service';

@Controller('http/oauth')
export class OAuthController {
  constructor(private readonly oauth: OAuthService) {}

  /** The owner's token for these settings (no token values). */
  @Post('status')
  @HttpCode(200)
  status(@Body() request: HttpOAuthRequestDto): HttpOAuthTokenStatus {
    return this.oauth.status(request);
  }

  /** New token without a browser (client credentials, password). */
  @Post('token')
  @HttpCode(200)
  token(@Body() request: HttpOAuthRequestDto): Promise<HttpOAuthTokenStatus> {
    return this.oauth.fetchToken(request);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() request: HttpOAuthRequestDto): Promise<HttpOAuthTokenStatus> {
    return this.oauth.refresh(request);
  }

  /** Starts an authorization code sign-in: open the returned page in the browser. */
  @Post('authorize')
  @HttpCode(200)
  authorize(@Body() request: HttpOAuthRequestDto): Promise<HttpOAuthAuthorization> {
    return this.oauth.authorize(request);
  }

  /** Waits (up to 5 minutes) for the sign-in to finish. */
  @Post('authorize/:flowId/wait')
  @HttpCode(200)
  wait(@Param('flowId') flowId: string): Promise<HttpOAuthTokenStatus> {
    return this.oauth.wait(flowId);
  }

  @Delete('authorize/:flowId')
  @HttpCode(204)
  cancel(@Param('flowId') flowId: string): void {
    this.oauth.cancel(flowId);
  }

  @Delete('tokens/:owner')
  @HttpCode(204)
  clear(@Param('owner') owner: string): void {
    if (!OAUTH_OWNER.test(owner)) throw new BadRequestException('Unknown token owner.');
    this.oauth.clear(owner);
  }

  /** Gives an unsaved tab's token to the request it was saved as. */
  @Post('tokens/move')
  @HttpCode(204)
  move(@Body() body: MoveOAuthTokenDto): void {
    this.oauth.move(body.from, body.to);
  }
}
