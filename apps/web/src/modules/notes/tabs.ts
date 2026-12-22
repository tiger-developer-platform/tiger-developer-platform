import { newId } from '@tiger-developer-platform/http-engine/request';

import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import { saverOf } from './lib/openPages';

export const NOTE_PAGE_KIND = 'notes:page';

/** A tab showing a page; the content is kept by the service, not with the tab. */
export interface NotePageTab extends BaseTab {
  kind: typeof NOTE_PAGE_KIND;
  pageId: string;
  /** Last known title, shown until the pages are loaded. */
  title: string;
}

export const isNoteTab = (tab: BaseTab): tab is NotePageTab => tab.kind === NOTE_PAGE_KIND;

export const createNoteTab = (pageId: string, title: string): NotePageTab => ({ kind: NOTE_PAGE_KIND, id: newId(), pageId, title });

const notePageKind: TabKindDefinition<NotePageTab> = {
  kind: NOTE_PAGE_KIND,
  serialize: ({ kind, id, pageId, title, pinned }) => ({ kind, id, pageId, title, pinned }),
  revive: (stored) =>
    typeof stored.pageId === 'string'
      ? {
          ...createNoteTab(stored.pageId, typeof stored.title === 'string' ? stored.title : ''),
          id: typeof stored.id === 'string' ? stored.id : newId(),
          pinned: stored.pinned === true || undefined,
        }
      : null,
  // The other window loads the page from the service, so it must be saved first.
  detachBlocker: (tab) => {
    const saver = saverOf(tab.pageId);
    if (!saver?.dirty) return null;
    void saver.flush();
    return 'The page is still being saved. Try again in a moment.';
  },
};

export const noteTabKinds = [notePageKind];
