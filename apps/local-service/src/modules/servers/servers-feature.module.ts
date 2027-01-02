import { Module } from '@nestjs/common';

import { CredentialModule } from '../../core/credentials/credential.module';
import { ItemCollectionsModule } from '../../core/item-collections/item-collections.module';
import { HttpFeatureModule } from '../http/http-feature.module';
import { kafkaRecipe } from './recipes/kafka.recipe';
import { postgresqlRecipe } from './recipes/postgresql.recipe';
import { SERVER_RECIPES } from './server-recipe';
import { ServersController } from './servers.controller';
import { ServersService } from './servers.service';
import { ServerSoftwareService } from './software.service';

/**
 * Servers that the app installs and runs on this computer. A new one is a recipe that is
 * added here. Downloads go through the HTTP client's proxy and trusted CAs.
 */
@Module({
  imports: [CredentialModule, ItemCollectionsModule, HttpFeatureModule],
  controllers: [ServersController],
  providers: [{ provide: SERVER_RECIPES, useValue: [kafkaRecipe, postgresqlRecipe] }, ServerSoftwareService, ServersService],
})
export class ServersFeatureModule {}
