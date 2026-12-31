import type { WorkbenchModule } from '../../core/workbench/types';
import { migrationTabKinds, type MigrationModuleTab } from './tabs';
import { useMigrationWorkbench } from './useMigrationWorkbench';

/** Moves data: copies tables between databases, updates columns from another table, and keeps what was run. */
export const migrationModule: WorkbenchModule<MigrationModuleTab> = {
  id: 'migration',
  label: 'Data Migration',
  tabKinds: migrationTabKinds,
  useWorkbench: useMigrationWorkbench,
};
