import { BadRequestException, Injectable } from '@nestjs/common';
import type { DatabaseType, MigrationDefinition, MigrationFile, MigrationImportResult, MigrationRun } from '@tiger-developer-platform/contracts';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { randomUUID } from 'node:crypto';

import { ConnectionsService } from '../database/connections/connections.service';
import { StartMigrationDto } from './dto/migration.dto';
import { MigrationMappingsService } from './mappings.service';
import { MigrationRunsService } from './runs.service';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isObject) : []);
const textOf = (value: unknown, longest = 200): string => (typeof value === 'string' ? value.slice(0, longest) : '');

/** Runs and saved mappings to and from a file. */
@Injectable()
export class MigrationFilesService {
  constructor(
    private readonly connections: ConnectionsService,
    private readonly mappings: MigrationMappingsService,
    private readonly runs: MigrationRunsService,
  ) {}

  export(runIds: string[], mappingIds: string[]): MigrationFile {
    const runs = runIds.map((id): MigrationFile['runs'][number] => {
      const { activity: _activity, imported: _imported, ...run } = this.runs.get(id);
      return run;
    });
    if (runs.some((run) => run.status === 'running' || run.status === 'stopping')) throw new BadRequestException('A migration that is running cannot be exported.');
    const mappings = mappingIds.map((id) => this.mappings.get(id)).map(({ name, sourceType, targetType, definition }) => ({ name, sourceType, targetType, definition }));
    const used = new Set([...runs, ...mappings].flatMap(({ definition }) => [definition.source.connectionId, definition.target.connectionId]));
    const connections = this.connections.findAll().filter(({ id }) => used.has(id)).map(({ id, name, type }) => ({ id, name, type }));
    return { format: 'tiger-migrations', version: 1, connections, mappings, runs };
  }

  import(file: Record<string, unknown>): MigrationImportResult {
    if (file.format !== 'tiger-migrations') throw new BadRequestException('This is not a file of exported migrations.');
    if (file.version !== 1) throw new BadRequestException('The file was made by a newer version of the app.');
    // Everything is checked before anything is kept.
    const here = this.connections.findAll();
    const known = new Map(listOf(file.connections).map((item) => [textOf(item.id), { name: textOf(item.name), type: textOf(item.type) }]));
    const missing = new Set<string>();
    const place = (side: { connectionId: string; schema: string }) => {
      const wanted = known.get(side.connectionId);
      const found = here.find(({ id }) => id === side.connectionId) ?? here.find(({ name, type }) => wanted && name.toLowerCase() === wanted.name.toLowerCase() && type === wanted.type);
      if (!found) missing.add(wanted?.name || 'a connection without a name');
      return { ...side, connectionId: found?.id ?? side.connectionId };
    };
    const definitionOf = (value: unknown, what: string): MigrationDefinition => {
      const made = plainToInstance(StartMigrationDto, value);
      if (!isObject(value) || validateSync(made, { whitelist: true }).length) throw new BadRequestException(`${what || 'An entry'} in the file is damaged.`);
      const definition = JSON.parse(JSON.stringify(made)) as MigrationDefinition;
      return { ...definition, source: place(definition.source), target: place(definition.target) };
    };
    // Made by version 0.0.29 or 0.0.30: without this they would be read as copies.
    const isUpdate = (item: Record<string, unknown>) => item.kind === 'update' || (isObject(item.definition) && Boolean(item.definition.update));
    const entries = { mappings: listOf(file.mappings), runs: listOf(file.runs) };
    const unsupported = [...entries.mappings, ...entries.runs].filter(isUpdate).length;
    const mappings = entries.mappings.filter((item) => !isUpdate(item)).map((item) => ({ name: textOf(item.name).trim(), sourceType: textOf(item.sourceType) as DatabaseType, targetType: textOf(item.targetType) as DatabaseType, definition: definitionOf(item.definition, textOf(item.name)) }));
    if (mappings.some(({ name }) => !name)) throw new BadRequestException('A mapping in the file has no name.');
    const runs = entries.runs.filter((item) => !isUpdate(item)).map((item) => {
      const definition = definitionOf(item.definition, textOf(item.name));
      const progress = listOf(item.progress);
      if (progress.length !== definition.tables.length || !UUID.test(textOf(item.id))) throw new BadRequestException(`${textOf(item.name) || 'A run'} in the file is damaged.`);
      return { ...(item as unknown as MigrationRun), definition };
    });

    let skipped = 0;
    for (const run of runs) if (!this.runs.addImported(run)) skipped++;
    for (const mapping of mappings) this.mappings.add(randomUUID(), mapping);
    return { mappings: mappings.length, runs: runs.length - skipped, skipped, unsupported, missing: [...missing] };
  }
}
