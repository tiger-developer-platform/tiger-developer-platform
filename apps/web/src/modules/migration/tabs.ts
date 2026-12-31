import type { MigrationDefinition } from '@tiger-developer-platform/contracts';

import type { SchemaRef } from '../../core/api/databases';
import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import { newUpdate, type UpdateDraft } from './lib/update';

/** Copies tables (source → target). */
export interface InsertTab extends BaseTab {
  // The kind that tabs of versions before this module have.
  kind: 'migration';
  /** Target connection: the tab takes this connection's environment color. */
  connectionId: string | null;
  source: SchemaRef | null;
  target: SchemaRef | null;
  /** Source tables selected when the tab was opened. */
  tables: string[];
  /** A saved mapping or an earlier run the tab was opened with. */
  start?: MigrationDefinition;
  /** The run shown; null while a migration is prepared. */
  runId: string | null;
}

/** Updates columns of a table with the rows of another one. */
export interface UpdateTab extends BaseTab {
  kind: 'migration:update';
  source: SchemaRef | null;
  target: SchemaRef | null;
  draft: UpdateDraft;
  runId: string | null;
}

/** Everything that was run. */
export interface HistoryTab extends BaseTab {
  kind: 'migration:history';
}

export type MigrationModuleTab = InsertTab | UpdateTab | HistoryTab;

export const isMigrationTab = (tab: BaseTab): tab is MigrationModuleTab => ['migration', 'migration:update', 'migration:history'].includes(tab.kind);

const newId = () => crypto.randomUUID();

export const createInsertTab = (patch: Partial<InsertTab> = {}): InsertTab => ({ kind: 'migration', id: newId(), connectionId: null, source: null, target: null, tables: [], runId: null, ...patch });
export const createUpdateTab = (patch: Partial<UpdateTab> = {}): UpdateTab => ({ kind: 'migration:update', id: newId(), source: null, target: null, draft: newUpdate(), runId: null, ...patch });
export const createHistoryTab = (): HistoryTab => ({ kind: 'migration:history', id: newId() });

/** Tabs are stored as they are; what an older version left out is filled in. */
const stored = <T extends MigrationModuleTab>(kind: T['kind'], create: () => T): TabKindDefinition<MigrationModuleTab> => ({
  kind,
  serialize: (tab) => ({ ...tab }),
  revive: (saved) => ({ ...create(), ...saved }) as T,
});

export const migrationTabKinds = [stored<InsertTab>('migration', createInsertTab), stored<UpdateTab>('migration:update', createUpdateTab), stored<HistoryTab>('migration:history', createHistoryTab)];
