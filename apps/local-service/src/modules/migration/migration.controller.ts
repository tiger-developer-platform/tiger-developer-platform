import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { MigrationCheck, MigrationFile, MigrationImportResult, MigrationMapping, MigrationMappingDetail, MigrationPreview, MigrationRun, MigrationRunSummary, MigrationTablePlan, MigrationUpdatePreview } from '@tiger-developer-platform/contracts';

import { DatabaseErrors } from './database-errors';
import { ExportMigrationsDto, ImportMigrationsDto, MappedTableDto, PlanMigrationDto, PreviewUpdateDto, StartMigrationDto, TableAtDto } from './dto/migration.dto';
import { MigrationFilesService } from './files.service';
import { MigrationMappingsService } from './mappings.service';
import { MigrationPlannerService } from './planner.service';
import { MigrationRunsService } from './runs.service';
import { MigrationUpdatesService } from './updates.service';

@Controller('migrations')
export class MigrationController {
  constructor(
    private readonly planner: MigrationPlannerService,
    private readonly runs: MigrationRunsService,
    private readonly mappings: MigrationMappingsService,
    private readonly updates: MigrationUpdatesService,
    private readonly files: MigrationFilesService,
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
  preview(@Body() body: MappedTableDto): Promise<MigrationPreview> {
    return this.planner.preview(body.source, body.target, body.table, body.count ?? false);
  }

  @Post('check')
  @HttpCode(200)
  @DatabaseErrors()
  check(@Body() body: MappedTableDto): Promise<MigrationCheck> {
    return this.planner.check(body.source, body.target, body.table);
  }

  @Post('create')
  @HttpCode(204)
  @DatabaseErrors()
  create(@Body() body: TableAtDto): Promise<void> {
    return this.planner.create(body.endpoint, body.table);
  }

  @Post('update/preview')
  @HttpCode(200)
  @DatabaseErrors()
  previewUpdate(@Body() { count, ...definition }: PreviewUpdateDto): Promise<MigrationUpdatePreview> {
    return this.updates.preview(definition, count);
  }

  @Post('export')
  @HttpCode(200)
  export(@Body() body: ExportMigrationsDto): MigrationFile {
    return this.files.export(body.runs, body.mappings);
  }

  @Post('import')
  @HttpCode(200)
  import(@Body() body: ImportMigrationsDto): MigrationImportResult {
    return this.files.import(body.file);
  }

  @Get('mappings')
  listMappings(): MigrationMapping[] {
    return this.mappings.list();
  }

  @Post('mappings')
  @HttpCode(200)
  saveMapping(@Body() body: StartMigrationDto): MigrationMapping {
    return this.mappings.save(body);
  }

  @Get('mappings/:id')
  getMapping(@Param('id', ParseUUIDPipe) id: string): MigrationMappingDetail {
    return this.mappings.get(id);
  }

  @Delete('mappings/:id')
  @HttpCode(204)
  deleteMapping(@Param('id', ParseUUIDPipe) id: string): void {
    this.mappings.delete(id);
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

  @Post('runs/:id/undo')
  @DatabaseErrors()
  undo(@Param('id', ParseUUIDPipe) id: string): Promise<MigrationRun> {
    return this.runs.undo(id);
  }

  @Delete('runs/:id/old-values')
  @HttpCode(200)
  @DatabaseErrors()
  dropOldValues(@Param('id', ParseUUIDPipe) id: string): Promise<MigrationRun> {
    return this.runs.dropOldValues(id);
  }

  @Delete('runs/:id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): void {
    this.runs.delete(id);
  }
}
