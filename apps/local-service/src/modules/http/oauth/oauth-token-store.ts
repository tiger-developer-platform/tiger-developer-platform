import { Logger } from '@nestjs/common';

import type { CredentialService } from '../../../core/credentials/credential.service';
import type { StorageService } from '../../../core/storage/storage.service';
import { SecretVault } from '../variables/secret-vault';

export interface StoredToken {
  /** Settings the token was issued for (see OAuthService.fingerprint). */
  fingerprint: string;
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  scope: string | null;
}

/**
 * OAuth tokens by auth owner. Tokens of saved requests, folders and
 * collections are stored encrypted in the database; those of unsaved tabs
 * ("tab-<id>") only in memory.
 */
export class OAuthTokenStore {
  private readonly logger = new Logger(OAuthTokenStore.name);
  private readonly vault: SecretVault;
  private readonly memory = new Map<string, StoredToken>();

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
  ) {
    this.vault = new SecretVault(credentials);
  }

  private get db() {
    return this.storage.getDatabase();
  }

  private inMemory(owner: string) {
    return owner.startsWith('tab-');
  }

  get(owner: string): StoredToken | null {
    if (this.inMemory(owner)) return this.memory.get(owner) ?? null;
    const row = this.db.prepare('SELECT data FROM http_oauth_tokens WHERE owner = ?').get(owner) as
      | { data: string }
      | undefined;
    if (!row) return null;
    try {
      return JSON.parse(this.vault.decrypt(row.data)) as StoredToken;
    } catch (error) {
      this.logger.warn(`OAuth token of ${owner} could not be read: ${String(error)}`);
      return null;
    }
  }

  set(owner: string, token: StoredToken): void {
    if (this.inMemory(owner)) {
      this.memory.set(owner, token);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO http_oauth_tokens (owner, data) VALUES (?, ?)
         ON CONFLICT(owner) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(owner, this.vault.encrypt(JSON.stringify(token)));
  }

  delete(owner: string): void {
    this.memory.delete(owner);
    this.db.prepare('DELETE FROM http_oauth_tokens WHERE owner = ?').run(owner);
  }

  /** Gives the token to another owner (an unsaved tab's token when the request is saved). */
  move(from: string, to: string): void {
    const token = this.get(from);
    if (!token) return;
    this.set(to, token);
    this.delete(from);
  }
}
