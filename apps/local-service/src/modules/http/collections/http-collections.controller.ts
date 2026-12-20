import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import type { HttpCollection, HttpCollectionNode, HttpCollectionsTree } from '@tiger-developer-platform/contracts';

import {
  CreateHttpNodeDto,
  HttpCollectionNameDto,
  ImportHttpCollectionDto,
  MoveHttpNodeDto,
  UpdateHttpCollectionSettingsDto,
  UpdateHttpNodeDto,
} from '../dto/collections.dto';
import { HttpCollectionsService } from './http-collections.service';

@Controller('http')
export class HttpCollectionsController {
  constructor(private readonly collections: HttpCollectionsService) {}

  @Get('collections')
  tree(): HttpCollectionsTree {
    return this.collections.tree();
  }

  @Post('collections/import')
  importCollection(@Body() body: ImportHttpCollectionDto): HttpCollection {
    return this.collections.importCollection(body);
  }

  @Post('collections')
  createCollection(@Body() body: HttpCollectionNameDto): HttpCollection {
    return this.collections.createCollection(body.name);
  }

  @Patch('collections/:id')
  renameCollection(@Param('id', ParseUUIDPipe) id: string, @Body() body: HttpCollectionNameDto): HttpCollection {
    return this.collections.renameCollection(id, body.name);
  }

  @Put('collections/:id/settings')
  updateCollectionSettings(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateHttpCollectionSettingsDto,
  ): HttpCollection {
    return this.collections.updateCollectionSettings(id, { variables: body.variables, auth: body.auth ?? null, script: body.script });
  }

  @Delete('collections/:id')
  @HttpCode(204)
  deleteCollection(@Param('id', ParseUUIDPipe) id: string): void {
    this.collections.deleteCollection(id);
  }

  @Post('nodes')
  createNode(@Body() body: CreateHttpNodeDto): HttpCollectionNode {
    return this.collections.createNode(body);
  }

  @Patch('nodes/:id')
  updateNode(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateHttpNodeDto): HttpCollectionNode {
    return this.collections.updateNode(id, body);
  }

  @Post('nodes/:id/move')
  @HttpCode(200)
  moveNode(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveHttpNodeDto): HttpCollectionNode {
    return this.collections.moveNode(id, {
      collectionId: body.collectionId,
      parentId: body.parentId ?? null,
      index: body.index,
    });
  }

  @Post('nodes/:id/duplicate')
  duplicateNode(@Param('id', ParseUUIDPipe) id: string): HttpCollectionNode {
    return this.collections.duplicateNode(id);
  }

  @Delete('nodes/:id')
  @HttpCode(204)
  deleteNode(@Param('id', ParseUUIDPipe) id: string): void {
    this.collections.deleteNode(id);
  }
}
