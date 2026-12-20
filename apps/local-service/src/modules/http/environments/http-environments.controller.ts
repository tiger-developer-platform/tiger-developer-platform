import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import type { HttpEnvironment } from '@tiger-developer-platform/contracts';

import { SaveHttpEnvironmentDto } from '../dto/collections.dto';
import { HttpEnvironmentsService } from './http-environments.service';

@Controller('http/environments')
export class HttpEnvironmentsController {
  constructor(private readonly environments: HttpEnvironmentsService) {}

  @Get()
  list(): HttpEnvironment[] {
    return this.environments.list();
  }

  @Post()
  create(@Body() body: SaveHttpEnvironmentDto): HttpEnvironment {
    return this.environments.create(body);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveHttpEnvironmentDto): HttpEnvironment {
    return this.environments.update(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  delete(@Param('id', ParseUUIDPipe) id: string): void {
    this.environments.delete(id);
  }
}
