import { Module } from '@nestjs/common';

import { ConnectionsModule } from '../connections/connections.module';
import { DriversModule } from '../drivers/drivers.module';
import { MigrationMappingsService } from './mappings.service';
import { MigrationController } from './migration.controller';
import { MigrationPlannerService } from './planner.service';
import { MigrationRunsService } from './runs.service';

/** Copies tables from one database to another, creating them where they are missing. */
@Module({
  imports: [ConnectionsModule, DriversModule],
  controllers: [MigrationController],
  providers: [MigrationMappingsService, MigrationPlannerService, MigrationRunsService],
})
export class MigrationModule {}
