import { Module } from '@nestjs/common';

import { DatabaseFeatureModule } from '../database/database-feature.module';
import { MigrationFilesService } from './files.service';
import { MigrationMappingsService } from './mappings.service';
import { MigrationController } from './migration.controller';
import { MigrationPlannerService } from './planner.service';
import { MigrationRunsService } from './runs.service';
import { MigrationUpdatesService } from './updates.service';

/**
 * Data migration: copies tables from one database to another, and updates
 * columns of a table with the rows of another one. It builds on the database
 * feature (connections and drivers).
 */
@Module({
  imports: [DatabaseFeatureModule],
  controllers: [MigrationController],
  providers: [MigrationFilesService, MigrationMappingsService, MigrationPlannerService, MigrationRunsService, MigrationUpdatesService],
})
export class MigrationFeatureModule {}
