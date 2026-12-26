import { Logger } from '@nestjs/common';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { SecretVault } from './secret-vault';

/** Auth fields that hold secrets (Bearer token, Basic and OAuth password, API key value, OAuth client secret). */
const SECRET_FIELDS = ['token', 'password', 'keyValue', 'clientSecret'] as const;

/** Stored auth field with the secrets, encrypted (JSON of the secret fields). */
const ENCRYPTED = 'secrets';

/**
 * Marker of an earlier format of this branch: the secrets were in the
 * credential store under "http-auth-<owner>". Read once and re-encrypted.
 */
const LEGACY_MARKER = 'secretsStored';

type Auth = Record<string, unknown>;

/** A {{variable}} reference is not a secret: it stays in the database as typed. */
const isSecret = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && !/^\s*\{\{[^{}]+\}\}\s*$/.test(value);

const isAuth = (value: unknown): value is Auth => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Auth secrets of saved requests, folders and collections. The database
 * keeps the auth with the secret fields empty and the secrets encrypted in
 * one field, so copies and deletes of rows carry them along.
 */
export class AuthSecrets {
  private readonly logger = new Logger(AuthSecrets.name);
  private readonly vault: SecretVault;

  constructor(private readonly credentials: CredentialService) {
    this.vault = new SecretVault(credentials);
  }

  /** True when the stored auth has secrets in plain text, or in the earlier format. */
  needsMigration(auth: unknown): boolean {
    return isAuth(auth) && (auth[LEGACY_MARKER] === true || SECRET_FIELDS.some((field) => isSecret(auth[field])));
  }

  /** The auth to store: secrets encrypted, their fields empty. */
  save(auth: Auth | null | undefined): Auth | null {
    if (!isAuth(auth)) return null;
    const { [ENCRYPTED]: _encrypted, [LEGACY_MARKER]: _legacy, ...stored } = auth;
    const secrets: Record<string, string> = {};
    for (const field of SECRET_FIELDS) {
      const value = stored[field];
      if (isSecret(value)) {
        secrets[field] = value;
        stored[field] = '';
      }
    }
    if (Object.keys(secrets).length > 0) stored[ENCRYPTED] = this.vault.encrypt(JSON.stringify(secrets));
    return stored;
  }

  /** The auth with its secrets decrypted. `owner` names the entry of the earlier format. */
  load(owner: string, auth: Auth | null): Auth | null {
    if (!isAuth(auth)) return auth;
    const { [ENCRYPTED]: encrypted, [LEGACY_MARKER]: legacy, ...loaded } = auth;
    try {
      let json: string | null = null;
      if (typeof encrypted === 'string') json = this.vault.decrypt(encrypted);
      else if (legacy === true) json = this.credentials.getSecret(`http-auth-${owner}`);
      const secrets: unknown = json ? JSON.parse(json) : {};
      if (isAuth(secrets)) {
        for (const field of SECRET_FIELDS) if (typeof secrets[field] === 'string') loaded[field] = secrets[field];
      }
    } catch (error) {
      this.logger.warn(`Auth secrets of ${owner} could not be read: ${String(error)}`);
    }
    return loaded;
  }

  /** Deletes the credential store entry of the earlier format. */
  removeLegacy(owner: string): void {
    try {
      this.credentials.deleteSecret(`http-auth-${owner}`);
    } catch (error) {
      this.logger.warn(`Auth secrets of ${owner} could not be deleted: ${String(error)}`);
    }
  }
}

/** Credential store entry of an auth (or of a request's auth) saved by an earlier version. */
export function legacyAuthAccounts(owner: string, json: string | null): string[] {
  try {
    const value: unknown = JSON.parse(json ?? 'null');
    if (!isAuth(value)) return [];
    return value[LEGACY_MARKER] === true || (isAuth(value.auth) && value.auth[LEGACY_MARKER] === true) ? [`http-auth-${owner}`] : [];
  } catch {
    return [];
  }
}
