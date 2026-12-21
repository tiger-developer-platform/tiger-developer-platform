import type { WorkbenchModule } from '../../core/workbench/types';
import { loadTabKinds, type LoadPlanTab } from './tabs';
import { useLoadWorkbench } from './useLoadWorkbench';

/** Load testing: HTTP scenarios run by many virtual users in the local service. */
export const loadModule: WorkbenchModule<LoadPlanTab> = {
  id: 'load',
  label: 'Load Testing',
  tabKinds: loadTabKinds,
  useWorkbench: useLoadWorkbench,
};
