import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import { emptyDraft, type MessageDraft } from './lib/draft';

/** A topic or a queue. */
export interface DestinationTab extends BaseTab {
  kind: 'messaging:destination';
  connectionId: string;
  destination: string;
}

/** The groups that read from a broker. */
export interface GroupsTab extends BaseTab {
  kind: 'messaging:groups';
  connectionId: string;
}

/** A message that is being written. */
export interface ComposeTab extends BaseTab {
  kind: 'messaging:compose';
  connectionId: string | null;
  draft: MessageDraft;
}

export type MessagingTab = DestinationTab | GroupsTab | ComposeTab;

const KINDS: string[] = ['messaging:destination', 'messaging:groups', 'messaging:compose'];
export const isMessagingTab = (tab: BaseTab): tab is MessagingTab => KINDS.includes(tab.kind);

const newId = () => crypto.randomUUID();

export const createDestinationTab = (connectionId: string, destination: string): DestinationTab => ({ kind: 'messaging:destination', id: newId(), connectionId, destination });
export const createGroupsTab = (connectionId: string): GroupsTab => ({ kind: 'messaging:groups', id: newId(), connectionId });
export const createComposeTab = (connectionId: string | null, draft: MessageDraft = emptyDraft()): ComposeTab => ({ kind: 'messaging:compose', id: newId(), connectionId, draft });

/** The space for stored tabs is shared by all of them; a longer value is kept only while the window is open. */
const MAX_STORED_VALUE = 100_000;

export const messagingTabKinds: Array<TabKindDefinition<MessagingTab>> = [
  {
    kind: 'messaging:destination',
    serialize: (tab) => ({ ...tab }),
    revive: (stored) => (typeof stored.connectionId === 'string' && typeof stored.destination === 'string' ? (stored as unknown as DestinationTab) : null),
  },
  {
    kind: 'messaging:groups',
    serialize: (tab) => ({ ...tab }),
    revive: (stored) => (typeof stored.connectionId === 'string' ? (stored as unknown as GroupsTab) : null),
  },
  {
    kind: 'messaging:compose',
    serialize: (tab) => {
      const { draft } = tab as ComposeTab;
      return { ...tab, draft: draft.value.length > MAX_STORED_VALUE ? { ...draft, value: '' } : draft };
    },
    revive: (stored) => ({ ...createComposeTab(null), ...stored, draft: { ...emptyDraft(), ...(stored.draft as Partial<MessageDraft> | undefined) } }) as ComposeTab,
    isBlank: (tab) => {
      const { draft } = tab as ComposeTab;
      return !draft.value && !draft.key && !draft.headers.length;
    },
  },
];
