import type { WorkbenchModule } from '../../core/workbench/types';
import { messagingTabKinds, type MessagingTab } from './tabs';
import { useMessagingWorkbench } from './useMessagingWorkbench';

/** Message brokers: what is in their topics and queues, who reads it, and sending messages. */
export const messagingModule: WorkbenchModule<MessagingTab> = {
  id: 'messaging',
  label: 'Messaging',
  tabKinds: messagingTabKinds,
  useWorkbench: useMessagingWorkbench,
};
