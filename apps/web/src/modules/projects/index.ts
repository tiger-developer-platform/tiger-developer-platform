import type { WorkbenchModule } from '../../core/workbench/types';
import { projectTabKinds, type ProjectFileTab } from './tabs';
import { useProjectsWorkbench } from './useProjectsWorkbench';

/** Folders with source code: their files in a tree, and an editor for them. */
export const projectsModule: WorkbenchModule<ProjectFileTab> = {
  id: 'projects',
  label: 'Projects',
  tabKinds: projectTabKinds,
  useWorkbench: useProjectsWorkbench,
};
