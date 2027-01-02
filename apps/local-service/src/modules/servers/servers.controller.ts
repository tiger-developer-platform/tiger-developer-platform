import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import type { ManagedServer, ServerLogPage, ServerProduct, ServerVersions } from '@tiger-developer-platform/contracts';

import { MoveToCollectionDto } from '../../core/item-collections/item-collections.dto';
import { CreateServerDto, LogQueryDto, ServerProgramDto, UpdateServerDto } from './servers.dto';
import { ServersService } from './servers.service';

/** Servers that run on this computer. Starting and installing go on after the answer; the list tells how far they are. */
@Controller('servers')
export class ServersController {
  constructor(private readonly servers: ServersService) {}

  @Get()
  list(): ManagedServer[] {
    return this.servers.list();
  }

  @Get('products')
  products(): Promise<ServerProduct[]> {
    return this.servers.products();
  }

  @Get('products/:product/versions')
  versions(@Param('product') product: string): Promise<ServerVersions> {
    return this.servers.versions(product);
  }

  @Post()
  create(@Body() body: CreateServerDto): Promise<ManagedServer> {
    return this.servers.create(body);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateServerDto): ManagedServer {
    return this.servers.update(id, body);
  }

  @Put(':id/program')
  changeProgram(@Param('id', ParseUUIDPipe) id: string, @Body() body: ServerProgramDto): Promise<ManagedServer> {
    return this.servers.changeProgram(id, body);
  }

  @Put(':id/collection')
  move(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveToCollectionDto): ManagedServer {
    return this.servers.move(id, body.collectionId);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.servers.remove(id);
  }

  @Post(':id/start')
  @HttpCode(204)
  start(@Param('id', ParseUUIDPipe) id: string): void {
    this.servers.start(id);
  }

  @Post(':id/stop')
  @HttpCode(204)
  stop(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.servers.stop(id);
  }

  @Post(':id/restart')
  @HttpCode(204)
  restart(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.servers.restart(id);
  }

  @Get(':id/log')
  log(@Param('id', ParseUUIDPipe) id: string, @Query() { after }: LogQueryDto): ServerLogPage {
    return this.servers.log(id, after);
  }

  @Get(':id/secrets/:name')
  secret(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string): { value: string } {
    return { value: this.servers.secret(id, name) };
  }
}
