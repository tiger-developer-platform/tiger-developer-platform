import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import type { ActiveRun, RunConfiguration, RunTarget, RunType, Toolchain, ToolchainReleases, Toolchains } from '@tiger-developer-platform/contracts';

import { TokenRequired } from '../../core/auth/token-required.guard';
import { RunConfigurationDto, TargetsQueryDto, ToolchainFolderDto } from './run.dto';
import { RunService } from './run.service';

const readable = async <T>(action: () => T | Promise<T>): Promise<T> => {
  try {
    return await action();
  } catch (error) {
    throw error instanceof HttpException ? error : new BadRequestException(error instanceof Error ? error.message : String(error));
  }
};

/** Running the programs of projects. Their output is in a terminal. */
@Controller('runs')
@UseGuards(TokenRequired)
export class RunController {
  constructor(private readonly runs: RunService) {}

  @Get('types')
  types(): RunType[] {
    return this.runs.types();
  }

  @Get('targets')
  targets(@Query() { projectId, type, path }: TargetsQueryDto): Promise<RunTarget[]> {
    return this.runs.targets(projectId, type, path);
  }

  @Get('active')
  active(): ActiveRun[] {
    return this.runs.activeRuns();
  }

  @Get('configurations')
  list(): RunConfiguration[] {
    return this.runs.list();
  }

  @Post('configurations')
  create(@Body() body: RunConfigurationDto): RunConfiguration {
    return this.runs.create(body);
  }

  @Put('configurations/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: RunConfigurationDto): RunConfiguration {
    return this.runs.update(id, body);
  }

  @Delete('configurations/:id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.runs.remove(id);
  }

  @Post('configurations/:id/start')
  start(@Param('id', ParseUUIDPipe) id: string): Promise<ActiveRun> {
    return this.runs.start(id);
  }

  @Post('configurations/:id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string): void {
    this.runs.stop(id);
  }

  @Get('toolchains/:type')
  toolchains(@Param('type') type: string): Promise<Toolchains> {
    return this.runs.toolchains(type).list();
  }

  @Get('toolchains/:type/releases')
  releases(@Param('type') type: string): Promise<ToolchainReleases> {
    return readable(() => this.runs.toolchains(type).releases());
  }

  @Post('toolchains/:type/check')
  @HttpCode(200)
  check(@Param('type') type: string, @Body() body: ToolchainFolderDto): Promise<Toolchain> {
    return readable(() => this.runs.toolchains(type).check(body.home));
  }

  @Post('toolchains/:type/delete')
  @HttpCode(204)
  removeToolchain(@Param('type') type: string, @Body() body: ToolchainFolderDto): Promise<void> {
    return readable(() => this.runs.toolchains(type).remove(body.home));
  }

  @Post('toolchains/:type/releases/:release')
  @HttpCode(204)
  download(@Param('type') type: string, @Param('release') release: string): Promise<void> {
    return readable(() => this.runs.toolchains(type).download(release));
  }

  @Delete('toolchains/:type/releases/:release')
  @HttpCode(204)
  cancel(@Param('type') type: string, @Param('release') release: string): Promise<void> {
    return readable(() => this.runs.toolchains(type).cancel(release));
  }
}
