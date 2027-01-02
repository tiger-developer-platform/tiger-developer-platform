import { Module } from '@nestjs/common';

import { ItemCollectionsController } from './item-collections.controller';
import { ItemCollectionsService } from './item-collections.service';

/** Imported by the modules whose items can be grouped. */
@Module({
  controllers: [ItemCollectionsController],
  providers: [ItemCollectionsService],
  exports: [ItemCollectionsService],
})
export class ItemCollectionsModule {}
