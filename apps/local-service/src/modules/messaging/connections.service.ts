import { BadRequestException, Inject, Injectable, NotFoundException, type OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import type { KafkaSettings, MessagingConnection, MessagingSecrets, MessagingSystem, SaveMessagingConnectionPayload, TestMessagingConnectionPayload } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { CredentialService } from '../../core/credentials/credential.service';
import { SecretVault } from '../../core/credentials/secret-vault';
import { ItemCollectionsService } from '../../core/item-collections/item-collections.service';
import { StorageService } from '../../core/storage/storage.service';
import { MESSAGING_DRIVERS, type MessagingDriver, type MessagingTarget } from './messaging-driver';

const VAULT_KEY_ACCOUNT = 'messaging-vault-key';
/** Of one secret; a private key has a few thousand characters. */
const MAX_SECRET = 100_000;

interface ConnectionRow {
  id: string;
  name: string;
  system: MessagingSystem;
  environment: MessagingConnection['environment'];
  read_only: number;
  settings_json: string;
  /** Encrypted JSON: the secrets by name. */
  secrets_encrypted: string;
  collection_id: string | null;
}

/** The saved connections to brokers, and the driver of each. */
@Injectable()
export class MessagingConnectionsService implements OnModuleInit {
  private readonly vault: SecretVault;

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
    private readonly backups: BackupRegistry,
    private readonly collections: ItemCollectionsService,
    @Inject(MESSAGING_DRIVERS) private readonly drivers: MessagingDriver[],
  ) {
    this.vault = new SecretVault(credentials, VAULT_KEY_ACCOUNT);
  }

  onModuleInit(): void {
    this.backups.register({ accounts: () => [VAULT_KEY_ACCOUNT] });
  }

  private get db() {
    return this.storage.getDatabase();
  }

  list(): MessagingConnection[] {
    const rows = this.db.prepare('SELECT * FROM messaging_connections ORDER BY name COLLATE NOCASE, id').all() as ConnectionRow[];
    return rows.map((row) => this.toConnection(row));
  }

  create(payload: SaveMessagingConnectionPayload): MessagingConnection {
    const id = randomUUID();
    this.write(id, payload, null);
    return this.toConnection(this.row(id));
  }

  update(id: string, payload: SaveMessagingConnectionPayload): MessagingConnection {
    this.write(id, payload, this.row(id));
    return this.toConnection(this.row(id));
  }

  move(id: string, collectionId: string | null): MessagingConnection {
    this.row(id);
    this.db.prepare('UPDATE messaging_connections SET collection_id = ? WHERE id = ?').run(this.collections.check('messaging', collectionId), id);
    return this.toConnection(this.row(id));
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM messaging_connections WHERE id = ?').run(id);
  }

  /** The driver of a saved connection, and what it needs to reach the broker. */
  open(id: string): { driver: MessagingDriver; target: MessagingTarget; readOnly: boolean } {
    const row = this.row(id);
    return { driver: this.driver(row.system), target: { name: row.name, settings: JSON.parse(row.settings_json) as KafkaSettings, secrets: this.secretsOf(row) }, readOnly: row.read_only === 1 };
  }

  /** The same for settings that are not saved yet. */
  prepare(payload: TestMessagingConnectionPayload): { driver: MessagingDriver; target: MessagingTarget } {
    const driver = this.driver(payload.system);
    const saved = payload.id ? this.secretsOf(this.row(payload.id)) : {};
    return { driver, target: { name: payload.name, settings: driver.parseSettings(payload.settings), secrets: this.mergeSecrets(driver, saved, payload.secrets) } };
  }

  private driver(system: string): MessagingDriver {
    const driver = this.drivers.find((item) => item.system === system);
    if (!driver) throw new BadRequestException(`This version cannot connect to "${system}".`);
    return driver;
  }

  private row(id: string): ConnectionRow {
    const row = this.db.prepare('SELECT * FROM messaging_connections WHERE id = ?').get(id) as ConnectionRow | undefined;
    if (!row) throw new NotFoundException('The connection was deleted.');
    return row;
  }

  private write(id: string, payload: SaveMessagingConnectionPayload, before: ConnectionRow | null): void {
    const driver = this.driver(payload.system);
    if (before && before.system !== payload.system) throw new BadRequestException('The system of a saved connection cannot be changed.');
    const settings = driver.parseSettings(payload.settings);
    const collectionId = payload.collectionId === undefined ? (before?.collection_id ?? null) : this.collections.check('messaging', payload.collectionId);
    const secrets = this.mergeSecrets(driver, before ? this.secretsOf(before, true) : {}, payload.secrets);
    this.db
      .prepare(
        `INSERT INTO messaging_connections (id, name, system, environment, read_only, settings_json, secrets_encrypted, collection_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, environment = excluded.environment, read_only = excluded.read_only, settings_json = excluded.settings_json, secrets_encrypted = excluded.secrets_encrypted, collection_id = excluded.collection_id`,
      )
      .run(id, payload.name.trim(), payload.system, payload.environment, payload.readOnly ? 1 : 0, JSON.stringify(settings), Object.keys(secrets).length ? this.vault.encrypt(JSON.stringify(secrets)) : '', collectionId);
  }

  private mergeSecrets(driver: MessagingDriver, saved: MessagingSecrets, changes: MessagingSecrets): MessagingSecrets {
    const merged = { ...saved };
    for (const [name, value] of Object.entries(changes)) {
      if (!driver.secretNames.includes(name) || typeof value !== 'string' || value.length > MAX_SECRET) throw new BadRequestException(`The secret "${name}" is not valid.`);
      if (value) merged[name] = value;
      else delete merged[name];
    }
    return merged;
  }

  /** `lenient`: secrets that cannot be read any more are as good as none, so that new ones can be saved. */
  private secretsOf(row: ConnectionRow, lenient = false): MessagingSecrets {
    if (!row.secrets_encrypted) return {};
    try {
      return JSON.parse(this.vault.decrypt(row.secrets_encrypted)) as MessagingSecrets;
    } catch (error) {
      if (lenient && !(error instanceof ServiceUnavailableException)) return {};
      if (error instanceof ServiceUnavailableException) throw error;
      throw new BadRequestException(`The saved password or key of "${row.name}" cannot be read on this computer. Edit the connection and enter it again.`);
    }
  }

  private toConnection(row: ConnectionRow): MessagingConnection {
    let savedSecrets: string[] = [];
    try {
      savedSecrets = Object.keys(this.secretsOf(row, true));
    } catch {
      // The credential store cannot be used now; connecting says so.
    }
    return {
      id: row.id,
      name: row.name,
      system: row.system,
      environment: row.environment,
      readOnly: row.read_only === 1,
      settings: JSON.parse(row.settings_json) as KafkaSettings,
      savedSecrets,
      capabilities: this.driver(row.system).capabilities,
      collectionId: row.collection_id,
    };
  }
}
