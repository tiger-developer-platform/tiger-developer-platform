import type { WorkbenchModule } from '../../core/workbench/types';
import DatabaseAbout from './DatabaseAbout';
import { databaseSettingsSections } from './settings/sections';
import { createQueryTab, databaseTabKinds, type WorkspaceTab } from './tabs';
import { useDatabaseWorkbench } from './useDatabaseWorkbench';

/** Connections, queries, table data and schema tools for SQL and document databases. */
export const databaseModule: WorkbenchModule<WorkspaceTab> = {
  id: 'database',
  label: 'Databases',
  tabKinds: databaseTabKinds,
  createDefaultTab: (first) => createQueryTab({ title: 'query-1.sql', sql: first ? 'SELECT 1;' : '' }),
  settingsSections: databaseSettingsSections,
  About: DatabaseAbout,
  useWorkbench: useDatabaseWorkbench,
};
