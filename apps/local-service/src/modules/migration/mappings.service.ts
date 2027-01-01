import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { DatabaseType, MigrationDefinition, MigrationMapping, MigrationMappingDetail } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';

import { StorageService } from '../../core/storage/storage.service';
import { ConnectionsService } from '../database/connections/connections.service';

interface MappingRow {
  id: string;
  name: string;
  source_type: DatabaseType;
  target_type: DatabaseType;
  table_count: number;
  definition_json: string;
  updated_at: string;
}

const mappingOf = (row: Omit<MappingRow, 'definition_json'>): MigrationMapping => ({ id: row.id, name: row.name, sourceType: row.source_type, targetType: row.target_type, tables: row.table_count, updatedAt: row.updated_at });

/** Mappings the user keeps to use them again. Those of update migrations (see MigrationRunsService) are not shown. */
@Injectable()
export class MigrationMappingsService {
  constructor(
    private readonly storage: StorageService,
    private readonly connections: ConnectionsService,
  ) {}

  private get db() {
    return this.storage.getDatabase();
  }

  list(): MigrationMapping[] {
    const rows = this.db.prepare("SELECT id, name, source_type, target_type, table_count, updated_at FROM migration_mappings WHERE kind = 'insert' ORDER BY name COLLATE NOCASE").all() as MappingRow[];
    return rows.map(mappingOf);
  }

  get(id: string): MigrationMappingDetail {
    const row = this.db.prepare("SELECT * FROM migration_mappings WHERE id = ? AND kind = 'insert'").get(id) as MappingRow | undefined;
    if (!row) throw new NotFoundException('The mapping was not found.');
    return { ...mappingOf(row), definition: JSON.parse(row.definition_json) as MigrationDefinition };
  }

  /** Keeps the definition under its name; one with the same name is replaced. */
  save(definition: MigrationDefinition): MigrationMapping {
    const name = definition.name.trim();
    if (!name) throw new BadRequestException('Give the mapping a name.');
    const [source, target] = [definition.source, definition.target].map(({ connectionId }) => this.connections.findOne(connectionId).type);
    return this.put(randomUUID(), { name, sourceType: source, targetType: target, definition });
  }

  /** Adds a mapping of a file; when the name is taken, under another one. */
  add(id: string, mapping: Omit<MigrationMappingDetail, 'id' | 'tables' | 'updatedAt'>): MigrationMapping {
    const taken = new Set(this.list().map(({ name }) => name.toLowerCase()));
    let { name } = mapping;
    for (let number = 2; taken.has(name.toLowerCase()); number++) name = `${mapping.name} (${number})`;
    return this.put(id, { ...mapping, name });
  }

  private put(newId: string, { name, sourceType, targetType, definition }: Omit<MigrationMappingDetail, 'id' | 'tables' | 'updatedAt'>): MigrationMapping {
    // One that is not shown gives its name away instead of being replaced unseen.
    this.db.prepare("UPDATE migration_mappings SET name = name || ' (update ' || id || ')' WHERE name = ? AND kind <> 'insert'").run(name);
    const { id } = this.db
      .prepare(
        `INSERT INTO migration_mappings (id, name, source_type, target_type, table_count, definition_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET name = excluded.name, kind = excluded.kind, source_type = excluded.source_type, target_type = excluded.target_type,
           table_count = excluded.table_count, definition_json = excluded.definition_json, updated_at = excluded.updated_at
         RETURNING id`,
      )
      .get(newId, name, sourceType, targetType, definition.tables.length, JSON.stringify({ ...definition, name }), new Date().toISOString()) as { id: string };
    return this.list().find((mapping) => mapping.id === id)!;
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM migration_mappings WHERE id = ?').run(id);
  }
}
