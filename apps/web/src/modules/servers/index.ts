import type { WorkbenchModule } from '../../core/workbench/types';
import { serversTabKinds, type ServersTab } from './tabs';
import { useServersWorkbench } from './useServersWorkbench';

/** Servers, such as Kafka and PostgreSQL, that are installed and run on this computer. */
export const serversModule: WorkbenchModule<ServersTab> = {
  id: 'servers',
  label: 'Servers',
  tabKinds: serversTabKinds,
  useWorkbench: useServersWorkbench,
};
