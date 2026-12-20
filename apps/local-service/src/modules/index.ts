import { DatabaseFeatureModule } from './database/database-feature.module';
import { HttpFeatureModule } from './http/http-feature.module';

/**
 * Feature modules loaded by the service. A new tool adds its Nest module
 * here; it may use `src/core` but not another feature's files.
 */
export const FEATURE_MODULES = [DatabaseFeatureModule, HttpFeatureModule];
