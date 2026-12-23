import type { WorkbenchModule } from '../../core/workbench/types';
import { chatTabKinds, type ChatTab } from './tabs';
import { useChatWorkbench } from './useChatWorkbench';

/** AI Chat: conversations with the model of the user's choice, kept by the local service. */
export const chatModule: WorkbenchModule<ChatTab> = {
  id: 'chat',
  label: 'AI Chat',
  tabKinds: chatTabKinds,
  useWorkbench: useChatWorkbench,
};
