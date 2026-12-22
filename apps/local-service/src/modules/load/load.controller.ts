import { Body, ConflictException, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import type { LoadPlan, LoadRunDetail, LoadRunSummary, LoadSampleDetail, LoadSamplesPage, StartLoadRunPayload } from '@tiger-developer-platform/contracts';

import { SaveLoadPlanDto, StartLoadRunDto } from './dto/load.dto';
import { LoadPlansService } from './load-plans.service';
import { LoadRunsService } from './load-runs.service';

@Controller('load')
export class LoadController {
  constructor(
    private readonly plans: LoadPlansService,
    private readonly runs: LoadRunsService,
  ) {}

  @Get('plans')
  list(): LoadPlan[] {
    return this.plans.list();
  }

  @Post('plans')
  create(@Body() body: SaveLoadPlanDto): LoadPlan {
    return this.plans.create(body);
  }

  @Put('plans/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveLoadPlanDto): LoadPlan {
    return this.plans.update(id, body);
  }

  @Delete('plans/:id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): void {
    if (this.runs.isRunning(id)) throw new ConflictException('Stop the running load test before deleting it.');
    this.plans.delete(id);
  }

  @Get('plans/:id/runs')
  planRuns(@Param('id', ParseUUIDPipe) id: string): LoadRunSummary[] {
    return this.plans.runs(id);
  }

  @Delete('plans/:id/runs/:runId')
  @HttpCode(204)
  deleteRun(@Param('id', ParseUUIDPipe) id: string, @Param('runId', ParseUUIDPipe) runId: string): void {
    this.plans.deleteRun(id, runId);
  }

  @Post('runs')
  start(@Body() body: StartLoadRunDto): Promise<LoadRunDetail> {
    return this.runs.start({
      planId: body.planId,
      config: body.config,
      scenarioName: body.scenarioName,
      environmentName: body.environmentName ?? null,
      // Read and checked by the engine (readLoadBundle).
      bundle: body.bundle as unknown as StartLoadRunPayload['bundle'],
    });
  }

  @Get('runs/active')
  active(): LoadRunSummary[] {
    return this.runs.activeRuns();
  }

  /** A run going on or saved; `after` leaves out the seconds the caller already has. */
  @Get('runs/:id')
  run(@Param('id', ParseUUIDPipe) id: string, @Query('after') after?: string): LoadRunDetail {
    return this.runs.get(id, Number(after) || 0);
  }

  /** The requests kept with a saved run, a page at a time. */
  @Get('runs/:id/requests')
  requests(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('step') stepId?: string,
    @Query('failed') failed?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ): LoadSamplesPage {
    return this.plans.samples(id, { stepId, failed: failed === 'true', offset: Number(offset) || 0, limit: Number(limit) || undefined });
  }

  @Get('runs/:id/requests/:number')
  request(@Param('id', ParseUUIDPipe) id: string, @Param('number', ParseIntPipe) number: number): LoadSampleDetail {
    return this.plans.sample(id, number);
  }

  @Post('runs/:id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string): void {
    this.runs.stop(id);
  }
}
