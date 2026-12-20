
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Entry } from '@napi-rs/keyring';

type SecretKind = 'password' | 'ssh';

/**
 * Stores secrets in the OS credential store (macOS Keychain, Windows
 * Credential Manager, Secret Service): connection passwords and SSH secrets,
 * and named secrets of feature modules.
 */
@Injectable()
export class CredentialService {
  private readonly logger = new Logger(CredentialService.name);

  private readonly serviceName = 'tiger-developer-platform';

  /**
   * Service name before the app was renamed (Tiger Database Studio). A secret
   * saved under it is moved to the new name when it is first read, and the old
   * entry is then deleted.
   */
  private readonly legacyServiceName = 'tiger-database-studio';

  /** Accounts whose old-name entry has been dealt with in this process. */
  private readonly legacyChecked = new Set<string>();

  private getEntry(connectionId: string, kind: SecretKind): Entry {
    return this.entryFor(this.accountOf(connectionId, kind));
  }

  private entryFor(account: string, serviceName = this.serviceName): Entry {
    // Windows names the entry "<username>.<service>" in Credential Manager. The
    // two are swapped there so entries are listed as
    // "tiger-developer-platform.connection-<id>". Entry.withTarget is not used: in
    // @napi-rs/keyring 2.1.2 it stores an empty secret on Windows.
    if (process.platform === 'win32') {
      return new Entry(account, serviceName);
    }

    return new Entry(serviceName, account);
  }

  /**
   * Reads a secret. One still saved under the old service name is moved to the
   * new name; an old entry left next to a new one (by an earlier version, which
   * copied without deleting) is deleted.
   */
  private read(account: string): string | null {
    const secret = this.entryFor(account).getPassword();
    if (this.legacyChecked.has(account)) return secret ?? null;
    if (secret !== null && secret !== undefined) {
      this.removeLegacy(account);
      return secret;
    }
    let legacy: string | null = null;
    try {
      legacy = this.entryFor(account, this.legacyServiceName).getPassword() ?? null;
    } catch {
      return null;
    }
    if (legacy) {
      this.entryFor(account).setPassword(legacy);
      this.logger.log(`Secret ${account} moved from the previous app name.`);
      this.removeLegacy(account);
    } else {
      this.legacyChecked.add(account);
    }
    return legacy;
  }

  /** Deletes the old-name entry of an account, if there is one. */
  private removeLegacy(account: string): void {
    this.legacyChecked.add(account);
    try {
      this.entryFor(account, this.legacyServiceName).deletePassword();
      this.logger.log(`Old entry of ${account} under the previous app name deleted.`);
    } catch {
      // Not stored under the old name.
    }
  }

  /** Deletes a secret under both names, so the old copy cannot come back. */
  private remove(account: string): boolean {
    let found = false;
    for (const serviceName of [this.serviceName, this.legacyServiceName]) {
      try {
        this.entryFor(account, serviceName).deletePassword();
        found = true;
      } catch {
        // Not stored under this name.
      }
    }
    return found;
  }

  private accountOf(connectionId: string, kind: SecretKind): string {
    return kind === 'password' ? `connection-${connectionId}` : `connection-${connectionId}-ssh`;
  }

  private save(connectionId: string, kind: SecretKind, secret: string): void {
    if (!secret) {
      throw new BadRequestException('Secret cannot be empty.');
    }

    this.getEntry(connectionId, kind).setPassword(secret);
    this.logger.log(`Credential (${kind}) saved for connection ${connectionId}.`);
  }

  private get(connectionId: string, kind: SecretKind): string | null {
    return this.read(this.accountOf(connectionId, kind));
  }

  private delete(connectionId: string, kind: SecretKind): void {
    if (this.remove(this.accountOf(connectionId, kind))) {
      this.logger.log(`Credential (${kind}) deleted for connection ${connectionId}.`);
    } else {
      this.logger.debug(`No ${kind} credential found for connection ${connectionId}.`);
    }
  }

  savePassword(connectionId: string, password: string): void {
    this.save(connectionId, 'password', password);
  }

  getPassword(connectionId: string): string | null {
    return this.get(connectionId, 'password');
  }

  deletePassword(connectionId: string): void {
    this.delete(connectionId, 'password');
  }

  saveSshSecret(connectionId: string, secret: string): void {
    this.save(connectionId, 'ssh', secret);
  }

  getSshSecret(connectionId: string): string | null {
    return this.get(connectionId, 'ssh');
  }

  deleteSshSecret(connectionId: string): void {
    this.delete(connectionId, 'ssh');
  }

  /**
   * Named secrets of feature modules. `account` should start with the
   * module's name (e.g. `http-env-<id>-<variable>`) so entries do not clash.
   */
  saveSecret(account: string, secret: string): void {
    if (!secret) {
      throw new BadRequestException('Secret cannot be empty.');
    }
    this.entryFor(account).setPassword(secret);
  }

  getSecret(account: string): string | null {
    return this.read(account);
  }

  deleteSecret(account: string): void {
    if (!this.remove(account)) this.logger.debug(`No secret found for ${account}.`);
  }
}
