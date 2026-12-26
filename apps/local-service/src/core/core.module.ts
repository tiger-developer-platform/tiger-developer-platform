import { Module } from '@nestjs/common';

import { BackupModule } from './backup/backup.module';
import { CredentialModule } from './credentials/credential.module';
import { StorageModule } from './storage/storage.module';

/**
 * Services every feature module may use: the app's SQLite store (global) and
 * the OS credential store. Core code never imports from `src/modules`.
 */
@Module({
  imports: [StorageModule, CredentialModule, BackupModule],
  exports: [StorageModule, CredentialModule],
})
export class CoreModule {}
