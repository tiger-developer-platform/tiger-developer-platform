import { Logger } from '@nestjs/common';
import type { HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { SecretVault } from './secret-vault';

/** A variable as stored: a secret's value is empty and `encrypted` holds it. */
type StoredVariable = HttpEnvironmentVariable & { encrypted?: string };

/** Variables as stored in JSON. */
export function storedVariables(json: string | null | undefined): StoredVariable[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? (value as StoredVariable[]) : [];
  } catch {
    return [];
  }
}

/**
 * {{variables}} with secret values. Secrets are stored encrypted (see
 * SecretVault). Earlier versions kept each secret in the OS credential store
 * under "<owner>-<variable id>" (the owner is e.g. "http-env-<id>"); those
 * are still read, and moved the next time the variables are saved.
 */
export class SecretVariables {
  private readonly logger = new Logger(SecretVariables.name);
  private readonly vault: SecretVault;

  constructor(private readonly credentials: CredentialService) {
    this.vault = new SecretVault(credentials);
  }

  /** The variables with secret values decrypted. */
  load(owner: string, variables: StoredVariable[]): HttpEnvironmentVariable[] {
    return variables.map(({ encrypted, ...variable }) => {
      if (!variable.secret) return variable;
      let value = '';
      try {
        value =
          typeof encrypted === 'string'
            ? this.vault.decrypt(encrypted)
            : (this.credentials.getSecret(`${owner}-${variable.id}`) ?? '');
      } catch (error) {
        this.logger.warn(`Secret of variable ${variable.name} could not be read: ${String(error)}`);
      }
      return { ...variable, value };
    });
  }

  /** The variables to store: secret values encrypted. Entries of the earlier format are deleted. */
  save(owner: string, next: HttpEnvironmentVariable[], previous: StoredVariable[]): StoredVariable[] {
    const stored = next.map((variable): StoredVariable => {
      if (!variable.secret) return variable;
      return variable.value ? { ...variable, value: '', encrypted: this.vault.encrypt(variable.value) } : variable;
    });
    this.removeLegacy(owner, previous);
    return stored;
  }

  /** Deletes the credential store entries of the earlier format. */
  removeLegacy(owner: string, variables: StoredVariable[]): void {
    for (const variable of variables) {
      if (variable.secret && typeof variable.encrypted !== 'string') {
        this.credentials.deleteSecret(`${owner}-${variable.id}`);
      }
    }
  }
}
