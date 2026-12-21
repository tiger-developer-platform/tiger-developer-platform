import { Module } from '@nestjs/common';

import { DatabaseFeatureModule } from '../database/database-feature.module';
import { HttpFeatureModule } from '../http/http-feature.module';
import { LoadController } from './load.controller';
import { LoadPlansService } from './load-plans.service';
import { LoadRunsService } from './load-runs.service';

/**
 * Load testing: plans and runs of HTTP scenarios with many virtual users.
 * It builds on the HTTP client (sending) and the database feature (query
 * steps), the one module that depends on others.
 */
@Module({
  imports: [HttpFeatureModule, DatabaseFeatureModule],
  controllers: [LoadController],
  providers: [LoadPlansService, LoadRunsService],
})
export class LoadFeatureModule {}
