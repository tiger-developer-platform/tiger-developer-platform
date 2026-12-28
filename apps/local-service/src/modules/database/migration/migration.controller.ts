import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { MigrationPreview, MigrationRun, MigrationRunSummary, MigrationTablePlan } from '@tiger-developer-platform/contracts';

import { DatabaseErrors } from './database-errors';
import { PlanMigrationDto, StartMigrationDto, TableAtDto } from './dto/migration.dto';
import { MigrationPlannerService } from './planner.service';
import { MigrationRunsService } from './runs.service';

@Controller('migrations')
export class MigrationController {
  constructor(
    private readonly planner: MigrationPlannerService,
    private readonly runs: MigrationRunsService,
  ) {}

  @Post('plan')
  @HttpCode(200)
  @DatabaseErrors()
  plan(@Body() body: PlanMigrationDto): Promise<MigrationTablePlan[]> {
    return this.planner.plan(body);
  }

  @Post('ddl')
  @HttpCode(200)
  @DatabaseErrors()
  async ddl(@Body() body: TableAtDto): Promise<{ ddl: string }> {
    return { ddl: await this.planner.createDdl(body.endpoint, body.table) };
  }

  @Post('preview')
  @HttpCode(200)
  @DatabaseErrors()
  preview(@Body() body: TableAtDto): Promise<MigrationPreview> {
    return this.planner.preview(body.endpoint, body.table, body.count ?? false);
  }

  @Get('runs')
  list(): MigrationRunSummary[] {
    return this.runs.list();
  }

  @Post('runs')
  @DatabaseErrors()
  start(@Body() body: StartMigrationDto): Promise<MigrationRun> {
    return this.runs.start(body);
  }

  @Get('runs/:id')
  get(@Param('id', ParseUUIDPipe) id: string): MigrationRun {
    return this.runs.get(id);
  }

  @Post('runs/:id/resume')
  @HttpCode(200)
  @DatabaseErrors()
  resume(@Param('id', ParseUUIDPipe) id: string): Promise<MigrationRun> {
    return this.runs.resume(id);
  }

  @Post('runs/:id/stop')
  @HttpCode(200)
  stop(@Param('id', ParseUUIDPipe) id: string): MigrationRun {
    return this.runs.stop(id);
  }

  @Delete('runs/:id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): void {
    this.runs.delete(id);
  }
}
