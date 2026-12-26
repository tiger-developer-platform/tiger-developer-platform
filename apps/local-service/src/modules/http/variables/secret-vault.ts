import { ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

import type { CredentialService } from '../../../core/credentials/credential.service';

/** Credential store entry that holds the key (base64, 32 bytes). */
export const VAULT_KEY_ACCOUNT = 'http-vault-key';
const PREFIX = 'v1:';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Encrypts HTTP client secrets (auth fields, secret variables, OAuth tokens)
 * with AES-256-GCM. Only the key lives in the OS credential store; the
 * encrypted values are kept in the database. The credential store limits an
 * entry to 2560 bytes (1280 characters on Windows), which tokens such as
 * JWTs often exceed, so values are not stored there directly.
 */
export class SecretVault {
  private key: Buffer | null = null;

  constructor(private readonly credentials: CredentialService) {}

  private getKey(): Buffer {
    if (this.key) return this.key;
    let stored: string | null;
    try {
      stored = this.credentials.getSecret(VAULT_KEY_ACCOUNT);
    } catch (error) {
      throw new ServiceUnavailableException(`The OS credential store cannot be used: ${String(error)}`);
    }
    const key = stored ? Buffer.from(stored, 'base64') : null;
    if (key && key.length === 32) {
      this.key = key;
      return key;
    }
    const created = randomBytes(32);
    this.credentials.saveSecret(VAULT_KEY_ACCOUNT, created.toString('base64'));
    this.key = created;
    return created;
  }

  encrypt(text: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.getKey(), iv);
    const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
  }

  /** Throws when the value was not encrypted with this key (or was changed). */
  decrypt(value: string): string {
    if (!value.startsWith(PREFIX)) throw new Error('Unknown secret format.');
    const data = Buffer.from(value.slice(PREFIX.length), 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.getKey(), data.subarray(0, IV_BYTES));
    decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  }
}
