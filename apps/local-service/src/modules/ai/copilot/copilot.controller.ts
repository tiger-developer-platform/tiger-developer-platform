import { Body, Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import type { CopilotStatus } from '@tiger-developer-platform/contracts';

import { CopilotDownloadDto, CopilotSignInDto } from './copilot.dto';
import { CopilotRuntimeService } from './copilot-runtime.service';
import { CopilotService } from './copilot.service';

/** Sets GitHub Copilot up: its component and the GitHub account. Each call answers with the new status. */
@Controller('ai/copilot')
export class CopilotController {
  constructor(
    private readonly runtime: CopilotRuntimeService,
    private readonly copilot: CopilotService,
  ) {}

  @Get()
  status(): Promise<CopilotStatus> {
    return this.copilot.status();
  }

  @Post('download')
  @HttpCode(200)
  download(@Body() payload: CopilotDownloadDto): Promise<CopilotStatus> {
    this.runtime.start(payload.registry || undefined);
    return this.copilot.status();
  }

  @Delete('download')
  async cancelDownload(): Promise<CopilotStatus> {
    await this.runtime.cancel();
    return this.copilot.status();
  }

  @Delete('runtime')
  async removeRuntime(): Promise<CopilotStatus> {
    await this.copilot.removeRuntime();
    return this.copilot.status();
  }

  @Post('sign-in')
  @HttpCode(200)
  async signIn(@Body() payload: CopilotSignInDto): Promise<CopilotStatus> {
    await this.copilot.startSignIn(payload.host || undefined);
    return this.copilot.status();
  }

  @Delete('sign-in')
  async cancelSignIn(): Promise<CopilotStatus> {
    await this.copilot.cancelSignIn();
    return this.copilot.status();
  }

  @Post('sign-out')
  @HttpCode(200)
  async signOut(): Promise<CopilotStatus> {
    await this.copilot.signOut();
    return this.copilot.status();
  }
}
