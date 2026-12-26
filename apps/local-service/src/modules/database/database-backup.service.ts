import { Injectable, type OnModuleInit } from '@nestjs/common';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { StorageService } from '../../core/storage/storage.service';

/** What the database module keeps outside the database: passwords of connections and the files of JDBC drivers. */
@Injectable()
export class DatabaseBackupService implements OnModuleInit {
  constructor(
    private readonly registry: BackupRegistry,
    private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      accounts: () => (this.storage.getDatabase().prepare('SELECT id FROM connection_profiles').all() as Array<{ id: string }>).flatMap(({ id }) => [`connection-${id}`, `connection-${id}-ssh`]),
      directories: ['drivers'],
    });
  }
}
