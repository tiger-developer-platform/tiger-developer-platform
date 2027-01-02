import type { CredentialService } from '../../../core/credentials/credential.service';
import { SecretVault as Vault } from '../../../core/credentials/secret-vault';

/** Credential store entry that holds the key. */
export const VAULT_KEY_ACCOUNT = 'http-vault-key';

/** Encrypts the HTTP client's secrets: auth fields, secret variables, OAuth tokens. */
export class SecretVault extends Vault {
  constructor(credentials: CredentialService) {
    super(credentials, VAULT_KEY_ACCOUNT);
  }
}
