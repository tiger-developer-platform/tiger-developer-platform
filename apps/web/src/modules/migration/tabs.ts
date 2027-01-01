import type { MigrationDefinition } from '@tiger-developer-platform/contracts';

import type { SchemaRef } from '../../core/api/databases';
import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';

/** Copies tables (source → target). */
export interface MigrationTab extends BaseTab {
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

/** Everything that was run. */
export interface HistoryTab extends BaseTab {
  kind: 'migration:history';
}

export type MigrationModuleTab = MigrationTab | HistoryTab;

export const isMigrationTab = (tab: BaseTab): tab is MigrationModuleTab => ['migration', 'migration:history'].includes(tab.kind);

const newId = () => crypto.randomUUID();

export const createMigrationTab = (patch: Partial<MigrationTab> = {}): MigrationTab => ({ kind: 'migration', id: newId(), connectionId: null, source: null, target: null, tables: [], runId: null, ...patch });
export const createHistoryTab = (): HistoryTab => ({ kind: 'migration:history', id: newId() });

/** Tabs are stored as they are; what an older version left out is filled in. */
const stored = <T extends MigrationModuleTab>(kind: T['kind'], create: () => T): TabKindDefinition<MigrationModuleTab> => ({
  kind,
  serialize: (tab) => ({ ...tab }),
  revive: (saved) => ({ ...create(), ...saved }) as T,
});

export const migrationTabKinds = [stored<MigrationTab>('migration', createMigrationTab), stored<HistoryTab>('migration:history', createHistoryTab)];
