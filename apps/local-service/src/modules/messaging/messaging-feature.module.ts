import { Module } from '@nestjs/common';

import { CredentialModule } from '../../core/credentials/credential.module';
import { ItemCollectionsModule } from '../../core/item-collections/item-collections.module';
import { MessagingConnectionsService } from './connections.service';
import { KafkaDriver } from './kafka/kafka.driver';
import { MESSAGING_DRIVERS, type MessagingDriver } from './messaging-driver';
import { MessagingController } from './messaging.controller';

/** Message brokers. A new system is a driver that is added here. */
@Module({
  imports: [CredentialModule, ItemCollectionsModule],
  controllers: [MessagingController],
  providers: [KafkaDriver, { provide: MESSAGING_DRIVERS, useFactory: (...drivers: MessagingDriver[]) => drivers, inject: [KafkaDriver] }, MessagingConnectionsService],
})
export class MessagingFeatureModule {}
