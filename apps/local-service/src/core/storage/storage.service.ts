
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';

import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { applyPendingRestore } from '../backup/pending-restore';
import { CredentialService } from '../credentials/credential.service';
import { takeOverLegacyData } from './legacy-data';
import { migrations } from './migrations';

@Injectable()
export class StorageService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(StorageService.name);

  private database!: DatabaseType;

  onModuleInit(): void {
    const dataDirectory = this.getDataDirectory();

    // A folder given by the environment (desktop portable build, tests) is used as it is.
    if (!process.env.TIGER_DATA_DIR) {
      try {
        if (takeOverLegacyData(dataDirectory, this.legacyDataDirectory())) {
          this.logger.log(`Data taken over from ${this.legacyDataDirectory()}.`);
        }
      } catch (error) {
        this.logger.warn(`The data of the previous app name could not be copied: ${String(error)}`);
      }
    }

    fs.mkdirSync(dataDirectory, { recursive: true });

    // A restore prepared before the app was closed replaces the database here.
    applyPendingRestore(dataDirectory, () => new CredentialService());

    const databasePath = path.join(
      dataDirectory,
      'studio.sqlite',
    );

    this.database = new Database(databasePath);

    this.database.pragma('journal_mode = WAL');
    this.database.pragma('foreign_keys = ON');
    this.database.pragma('busy_timeout = 5000');

    this.initializeSchema();

    this.logger.log(`SQLite database: ${databasePath}`);
  }

  onModuleDestroy(): void {
    if (this.database?.open) {
      this.database.close();
      this.logger.log('SQLite database connection closed.');
    }
  }

  getDatabase(): DatabaseType {
    if (!this.database?.open) {
      throw new Error('Database connection is not available.');
    }

    return this.database;
  }

  getDataDirectory(): string {
    if (process.env.TIGER_DATA_DIR) {
      return path.resolve(process.env.TIGER_DATA_DIR);
    }
    return this.platformDataDirectory('Tiger Developer Platform', 'tiger-developer-platform');
  }

  /** Data folder of the app's previous name (Tiger Database Studio). */
  private legacyDataDirectory(): string {
    return this.platformDataDirectory('Tiger Database Studio', 'tiger-database-studio');
  }

  private platformDataDirectory(name: string, linuxName: string): string {
    const homeDirectory = os.homedir();

    switch (process.platform) {
      case 'darwin':
        return path.join(homeDirectory, 'Library', 'Application Support', name);

      case 'win32':
        return path.join(
          process.env.APPDATA || path.join(homeDirectory, 'AppData', 'Roaming'),
          name,
        );

      default:
        return path.join(
          process.env.XDG_DATA_HOME || path.join(homeDirectory, '.local', 'share'),
          linuxName,
        );
    }
  }

  /**
   * Applies pending schema migrations in order.
   */
  private initializeSchema(): void {
    const currentVersion = this.database.pragma('user_version', {
      simple: true,
    }) as number;

    const pending = migrations
      .filter((migration) => migration.version > currentVersion)
      .sort((a, b) => a.version - b.version);

    for (const migration of pending) {
      // PRAGMA foreign_keys cannot be changed inside a transaction.
      if (migration.disableForeignKeys) {
        this.database.pragma('foreign_keys = OFF');
      }

      try {
        this.database.transaction(() => {
          this.database.exec(migration.up);

          if (migration.disableForeignKeys) {
            const violations = this.database.pragma('foreign_key_check') as unknown[];

            if (violations.length > 0) {
              throw new Error(
                `Migration ${migration.version} left ${violations.length} foreign key violation(s).`,
              );
            }
          }

          this.database.pragma(`user_version = ${migration.version}`);
        })();
      } finally {
        if (migration.disableForeignKeys) {
          this.database.pragma('foreign_keys = ON');
        }
      }

      this.logger.log(
        `Applied migration ${migration.version}: ${migration.description}`,
      );
    }

    const latestVersion = Math.max(
      currentVersion,
      ...migrations.map((migration) => migration.version),
    );

    this.database
      .prepare(
        `
        INSERT INTO app_metadata (key, value)
        VALUES ('database_version', @version)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value,
          updated_at = CURRENT_TIMESTAMP
      `,
      )
      .run({ version: String(latestVersion) });
  }
}
