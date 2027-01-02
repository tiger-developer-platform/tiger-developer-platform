import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import type { CollectionScope, ItemCollection } from '@tiger-developer-platform/contracts';

import { CreateItemCollectionDto, UpdateItemCollectionDto } from './item-collections.dto';
import { ItemCollectionsService } from './item-collections.service';

const SCOPES: Record<CollectionScope, CollectionScope> = { messaging: 'messaging', servers: 'servers', projects: 'projects' };
const scopePipe = new ParseEnumPipe(SCOPES);

@Controller('item-collections/:scope')
export class ItemCollectionsController {
  constructor(private readonly collections: ItemCollectionsService) {}

  @Get()
  list(@Param('scope', scopePipe) scope: CollectionScope): ItemCollection[] {
    return this.collections.list(scope);
  }

  @Post()
  create(@Param('scope', scopePipe) scope: CollectionScope, @Body() body: CreateItemCollectionDto): ItemCollection {
    return this.collections.create(scope, body);
  }

  @Patch(':id')
  update(@Param('scope', scopePipe) scope: CollectionScope, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateItemCollectionDto): ItemCollection {
    return this.collections.update(scope, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('scope', scopePipe) scope: CollectionScope, @Param('id', ParseUUIDPipe) id: string): void {
    this.collections.remove(scope, id);
  }
}
