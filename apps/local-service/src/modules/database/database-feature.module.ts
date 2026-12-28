import { Module } from '@nestjs/common';

import { ConnectionsModule } from './connections/connections.module';
import { DatabaseBackupService } from './database-backup.service';
import { DriversModule } from './drivers/drivers.module';
import { JdbcDriversModule } from './jdbc-drivers/jdbc-drivers.module';
import { MigrationModule } from './migration/migration.module';
import { QueriesModule } from './queries/queries.module';

/**
 * Database feature: connection profiles and collections, database drivers
 * (native and JDBC), queries, scripts, table data and schema tools.
 */
@Module({
  imports: [ConnectionsModule, DriversModule, JdbcDriversModule, MigrationModule, QueriesModule],
  providers: [DatabaseBackupService],
  // The load test module runs queries of scenario steps.
  exports: [ConnectionsModule, DriversModule],
})
export class DatabaseFeatureModule {}
