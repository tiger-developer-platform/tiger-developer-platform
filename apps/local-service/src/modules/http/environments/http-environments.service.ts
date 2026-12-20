import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  HttpEnvironment,
  SaveHttpEnvironmentPayload,
} from '@tiger-developer-platform/contracts';

import { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { SecretVariables, storedVariables } from '../variables/secret-variables';

interface EnvironmentRow {
  id: string;
  name: string;
  variables_json: string;
  position: number;
}

/** Account of a secret variable in the OS credential store. */
export const secretAccount = (environmentId: string, variableId: string) => `${owner(environmentId)}-${variableId}`;

const owner = (environmentId: string) => `http-env-${environmentId}`;

/**
 * Environments of the HTTP client: named sets of {{variables}}. Secret values
 * are stored encrypted (key in the OS credential store).
 */
@Injectable()
export class HttpEnvironmentsService {
  private readonly secrets: SecretVariables;

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
  ) {
    this.secrets = new SecretVariables(credentials);
  }

  private get db() {
    return this.storage.getDatabase();
  }

  private row(id: string): EnvironmentRow {
    const row = this.db.prepare('SELECT * FROM http_environments WHERE id = ?').get(id) as EnvironmentRow | undefined;
    if (!row) throw new NotFoundException('Environment not found.');
    return row;
  }

  /** The environment with secret values read from the credential store. */
  private toEnvironment(row: EnvironmentRow): HttpEnvironment {
    return {
      id: row.id,
      name: row.name,
      position: row.position,
      variables: this.secrets.load(owner(row.id), storedVariables(row.variables_json)),
    };
  }

  list(): HttpEnvironment[] {
    const rows = this.db.prepare('SELECT * FROM http_environments ORDER BY position, created_at').all() as EnvironmentRow[];
    return rows.map((row) => this.toEnvironment(row));
  }

  create(payload: SaveHttpEnvironmentPayload): HttpEnvironment {
    const id = randomUUID();
    const { next } = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM http_environments').get() as {
      next: number;
    };
    this.db
      .prepare('INSERT INTO http_environments (id, name, variables_json, position) VALUES (?, ?, ?, ?)')
      .run(id, payload.name.trim(), '[]', next);
    return this.update(id, payload);
  }

  /** Replaces the name and variables; secrets go to the credential store. */
  update(id: string, payload: SaveHttpEnvironmentPayload): HttpEnvironment {
    const stored = this.secrets.save(owner(id), payload.variables, storedVariables(this.row(id).variables_json));

    this.db
      .prepare('UPDATE http_environments SET name = ?, variables_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(payload.name.trim(), JSON.stringify(stored), id);
    return this.toEnvironment(this.row(id));
  }

  delete(id: string): void {
    this.secrets.removeLegacy(owner(id), storedVariables(this.row(id).variables_json));
    this.db.prepare('DELETE FROM http_environments WHERE id = ?').run(id);
  }
}
