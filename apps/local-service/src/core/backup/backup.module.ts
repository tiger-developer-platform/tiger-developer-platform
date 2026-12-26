import { Global, Module } from '@nestjs/common';

import { CredentialModule } from '../credentials/credential.module';
import { BackupController } from './backup.controller';
import { BackupRegistry } from './backup.registry';
import { BackupService } from './backup.service';

/** Global, so that every feature module can register what it keeps outside the database. */
@Global()
@Module({
  imports: [CredentialModule],
  controllers: [BackupController],
  providers: [BackupRegistry, BackupService],
  exports: [BackupRegistry],
})
export class BackupModule {}
