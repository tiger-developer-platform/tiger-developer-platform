import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import type { HttpScenario, HttpScenarioRun, HttpScenarioRunSummary } from '@tiger-developer-platform/contracts';

import { SaveHttpScenarioDto, SaveHttpScenarioRunDto } from '../dto/scenarios.dto';
import { HttpScenariosService } from './http-scenarios.service';

@Controller('http/scenarios')
export class HttpScenariosController {
  constructor(private readonly scenarios: HttpScenariosService) {}

  @Get()
  list(): HttpScenario[] {
    return this.scenarios.list();
  }

  @Post()
  create(@Body() body: SaveHttpScenarioDto): HttpScenario {
    return this.scenarios.create(body);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveHttpScenarioDto): HttpScenario {
    return this.scenarios.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): void {
    this.scenarios.delete(id);
  }

  @Get(':id/runs')
  runs(@Param('id', ParseUUIDPipe) id: string): HttpScenarioRunSummary[] {
    return this.scenarios.runs(id);
  }

  @Get(':id/runs/:runId')
  run(@Param('id', ParseUUIDPipe) id: string, @Param('runId', ParseUUIDPipe) runId: string): HttpScenarioRun {
    return this.scenarios.run(id, runId);
  }

  @Post(':id/runs')
  addRun(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveHttpScenarioRunDto): HttpScenarioRunSummary {
    return this.scenarios.addRun(id, body);
  }

  @Delete(':id/runs')
  @HttpCode(204)
  clearRuns(@Param('id', ParseUUIDPipe) id: string): void {
    this.scenarios.clearRuns(id);
  }
}
