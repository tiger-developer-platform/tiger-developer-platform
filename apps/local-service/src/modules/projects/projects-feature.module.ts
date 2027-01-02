import { Module } from '@nestjs/common';

import { ItemCollectionsModule } from '../../core/item-collections/item-collections.module';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

/** Folders with source code, and working on their files. */
@Module({
  imports: [ItemCollectionsModule],
  controllers: [ProjectsController],
  providers: [ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsFeatureModule {}
