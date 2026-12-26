import { Injectable, type OnModuleInit } from '@nestjs/common';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { StorageService } from '../../core/storage/storage.service';
import { legacyAuthAccounts } from './variables/auth-secrets';
import { storedVariables } from './variables/secret-variables';
import { VAULT_KEY_ACCOUNT } from './variables/secret-vault';

/** The HTTP client's entries in the credential store: the key of its encrypted values, and secrets of earlier versions. */
@Injectable()
export class HttpBackupService implements OnModuleInit {
  constructor(
    private readonly registry: BackupRegistry,
    private readonly storage: StorageService,
  ) {}

  onModuleInit(): void {
    this.registry.register({ accounts: () => [VAULT_KEY_ACCOUNT, ...this.legacyAccounts()] });
  }

  private legacyAccounts(): string[] {
    const database = this.storage.getDatabase();
    const environments = database.prepare('SELECT id, variables_json FROM http_environments').all() as Array<{ id: string; variables_json: string }>;
    const collections = database.prepare('SELECT id, variables_json, auth_json FROM http_collections').all() as Array<{ id: string; variables_json: string | null; auth_json: string | null }>;
    const nodes = database.prepare('SELECT id, auth_json, request_json FROM http_nodes').all() as Array<{ id: string; auth_json: string | null; request_json: string | null }>;
    const ofVariables = (owner: string, json: string | null) => storedVariables(json).flatMap((variable) => (variable.secret && typeof variable.encrypted !== 'string' ? [`${owner}-${variable.id}`] : []));
    return [
      ...environments.flatMap((row) => ofVariables(`http-env-${row.id}`, row.variables_json)),
      ...collections.flatMap((row) => [...ofVariables(`http-col-${row.id}`, row.variables_json), ...legacyAuthAccounts(`col-${row.id}`, row.auth_json)]),
      ...nodes.flatMap((row) => [...legacyAuthAccounts(`node-${row.id}`, row.auth_json), ...legacyAuthAccounts(`node-${row.id}`, row.request_json)]),
    ];
  }
}
