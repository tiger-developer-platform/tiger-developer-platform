import { BadRequestException, Injectable, type OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { AiProvider, AiProviderId, AiSettings, SaveAiSettingsPayload } from '@tiger-developer-platform/contracts';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { CredentialService } from '../../core/credentials/credential.service';
import { StorageService } from '../../core/storage/storage.service';
import { AI_PROVIDERS, type ProviderDefinition, providerById } from './ai-providers';

interface SettingsRow {
  enabled: number;
  provider: string;
  send_bodies: number;
  confirm_send: number;
}

interface ProviderRow {
  provider: string;
  model: string;
  base_url: string | null;
}

/** All a call needs: which API, where, with which key and model. */
export interface AiConnection {
  provider: ProviderDefinition;
  baseUrl: string;
  model: string;
  /** null: the server is called without one. */
  key: string | null;
}

const keyAccount = (id: AiProviderId) => `ai-${id}-key`;

/** AI settings: the choices in the database, and an API key per provider in the OS credential store. */
@Injectable()
export class AiSettingsService implements OnModuleInit {
  constructor(
    private readonly storage: StorageService,
    private readonly credentials: CredentialService,
    @Optional() private readonly backups?: BackupRegistry,
  ) {}

  onModuleInit(): void {
    this.backups?.register({ accounts: () => AI_PROVIDERS.map((provider) => keyAccount(provider.id)) });
  }

  get(): AiSettings {
    const row = this.storage.getDatabase().prepare('SELECT * FROM ai_settings WHERE id = 1').get() as SettingsRow | undefined;
    const provider = providerById(row?.provider)?.id ?? AI_PROVIDERS[0].id;
    const providers = this.providers();
    const current = providers.find((item) => item.id === provider)!;
    const enabled = row?.enabled === 1;
    return {
      enabled,
      provider,
      providers,
      ready: enabled && Boolean(current.model && (current.baseUrl || current.needsSignIn)) && (current.hasKey || !current.needsKey),
      sendBodies: row?.send_bodies !== 0,
      confirmSend: row?.confirm_send !== 0,
    };
  }

  save(payload: SaveAiSettingsPayload): AiSettings {
    const { provider, model, baseUrl, key } = this.connection(payload);
    if (payload.enabled) {
      if (provider.needsKey && !key) throw new BadRequestException('Enter an API key to turn AI assistance on.');
      if (!baseUrl && !provider.needsSignIn) throw new BadRequestException('Enter the address of the API.');
      if (!model) throw new BadRequestException('Choose a model.');
    }
    // Also removes the key when it was saved for another address.
    if (key) this.withStore(() => this.credentials.saveSecret(keyAccount(provider.id), key));
    else this.withStore(() => this.credentials.deleteSecret(keyAccount(provider.id)));

    const database = this.storage.getDatabase();
    database.transaction(() => {
      database
        .prepare(
          `INSERT INTO ai_settings (id, enabled, provider, send_bodies, confirm_send, updated_at)
           VALUES (1, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, provider = excluded.provider, send_bodies = excluded.send_bodies,
             confirm_send = excluded.confirm_send, updated_at = CURRENT_TIMESTAMP`,
        )
        .run(payload.enabled ? 1 : 0, provider.id, payload.sendBodies ? 1 : 0, payload.confirmSend ? 1 : 0);
      database
        .prepare(
          `INSERT INTO ai_providers (provider, model, base_url) VALUES (?, ?, ?)
           ON CONFLICT (provider) DO UPDATE SET model = excluded.model, base_url = excluded.base_url`,
        )
        .run(provider.id, model, provider.editableUrl ? baseUrl : null);
    })();
    return this.get();
  }

  /** The connection to use: the saved one, or the one typed in the settings (with the saved key unless one is typed). */
  connection(typed?: SaveAiSettingsPayload): AiConnection {
    const saved = this.get();
    const provider = providerById(typed?.provider ?? saved.provider);
    if (!provider) throw new BadRequestException('Choose one of the listed providers.');
    const current = saved.providers.find((item) => item.id === provider.id)!;
    if (!typed) return { provider, baseUrl: current.baseUrl, model: current.model, key: this.savedKey(provider.id) };

    const model = typed.model.trim();
    if (provider.models.length && !provider.models.some((item) => item.id === model)) {
      throw new BadRequestException('Choose one of the listed models.');
    }
    const baseUrl = provider.editableUrl && typed.baseUrl !== undefined ? parseBaseUrl(typed.baseUrl) : current.baseUrl;
    const typedKey = typed.apiKey?.trim();
    // Header values cannot hold spaces or line breaks; a key pasted with extra text would fail later.
    if (typedKey && !/^[\x21-\x7e]+$/.test(typedKey)) {
      throw new BadRequestException('The API key has characters a key cannot have. Paste only the key.');
    }
    // A saved key belongs to the server it was entered for.
    const sameServer = origin(baseUrl) === origin(current.baseUrl);
    return { provider, baseUrl, model, key: typedKey ?? (sameServer ? this.savedKey(provider.id) : null) };
  }

  /** The saved connection of any provider that is set up, with the given model. */
  connectionTo(id: AiProviderId, model: string): AiConnection {
    const saved = this.get();
    if (!saved.enabled) throw new BadRequestException('AI assistance is not set up. Turn it on in Settings.');
    if (!model.trim()) throw new BadRequestException('Choose a model first.');
    const connection = this.connection({ provider: id, model, enabled: true, sendBodies: saved.sendBodies, confirmSend: saved.confirmSend });
    const { needsKey, label } = connection.provider;
    if (needsKey && !connection.key) throw new BadRequestException(`No API key is saved for ${label}. Add it in Settings.`);
    if (!connection.baseUrl && connection.provider.editableUrl) throw new BadRequestException(`Enter the address of ${label} in Settings.`);
    return connection;
  }

  private providers(): AiProvider[] {
    const rows = this.storage.getDatabase().prepare('SELECT * FROM ai_providers').all() as ProviderRow[];
    return AI_PROVIDERS.map(({ id, label, keyUrl, needsKey, needsSignIn = false, baseUrl, editableUrl, models }) => {
      const row = rows.find((item) => item.provider === id);
      return {
        id,
        label,
        keyUrl,
        needsKey,
        needsSignIn,
        hasKey: this.savedKey(id) !== null,
        baseUrl: (editableUrl ? row?.base_url : null) ?? baseUrl,
        editableUrl,
        // A model that is no longer offered falls back to the default one.
        model: models.length ? (models.find((model) => model.id === row?.model) ?? models[0]).id : (row?.model ?? ''),
        models,
      };
    });
  }

  private savedKey(id: AiProviderId): string | null {
    return this.withStore(() => this.credentials.getSecret(keyAccount(id))) || null;
  }

  private withStore<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      throw new ServiceUnavailableException(`The OS credential store cannot be used: ${String(error)}`);
    }
  }
}

const origin = (url: string) => (url ? new URL(url).origin : '');

/** An API address as typed, without a slash or the endpoint at the end; "" when empty. */
function parseBaseUrl(value: string): string {
  const text = value.trim();
  if (!text) return '';
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new BadRequestException('Enter the address of the API, such as http://localhost:1234/v1.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new BadRequestException('The address must start with http:// or https://.');
  if (url.username || url.password || url.search || url.hash) {
    throw new BadRequestException('The address cannot hold a user name, a password or parameters. Enter a key in its own field.');
  }
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}
