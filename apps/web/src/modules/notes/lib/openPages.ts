import type { NotePage, SaveNotePagePayload } from '@tiger-developer-platform/contracts';

import type { PageSaver } from './pageSaver';

/**
 * The pages open in this window, outside React: tabs ask whether a page is
 * saved before they close, and unsaved changes are kept when the window goes.
 */
interface OpenPage {
  saver: PageSaver;
  /** The page changed in another window: loads it again. */
  reload: () => void;
}

const openPages = new Map<string, OpenPage>();
/** Pages being created: their tab is already open. */
const creating = new Map<string, Promise<unknown>>();

export function registerPage(pageId: string, page: OpenPage): () => void {
  openPages.set(pageId, page);
  return () => {
    if (openPages.get(pageId) === page) openPages.delete(pageId);
  };
}

export const saverOf = (pageId: string) => openPages.get(pageId)?.saver ?? null;

/** Saves every open page; false when one could not be saved. */
export const flushPages = async () => (await Promise.all([...openPages.values()].map(({ saver }) => saver.flush()))).every(Boolean);

/** Changes a page outside its editor: saves the editor's changes first and loads the page again after. */
export async function changePage(pageId: string, change: () => Promise<NotePage>): Promise<void> {
  const open = openPages.get(pageId);
  if (open && !(await open.saver.flush())) throw new Error('The page has changes that could not be saved. Open it to save them first.');
  const { revision } = await change();
  open?.reload();
  announce({ type: 'page', pageId, revision });
}

export function trackCreation(pageId: string, promise: Promise<unknown>): void {
  creating.set(pageId, promise);
  const done = () => creating.delete(pageId);
  promise.then(done, done);
}

export const creationOf = (pageId: string) => creating.get(pageId) ?? Promise.resolve();

// Changes not saved when the window closes

const draftKey = (pageId: string) => `tiger.notes.draft.${pageId}`;

function keepDrafts(): void {
  for (const [pageId, { saver }] of openPages) {
    const unsaved = saver.unsaved();
    if (!unsaved) continue;
    try {
      window.localStorage.setItem(draftKey(pageId), JSON.stringify(unsaved));
    } catch {
      // Storage is full or blocked: the save below may still get through.
    }
    void saver.flush();
  }
}

/** The changes kept from the last time the page was open, if any (removed from the storage). */
export function takeDraft(pageId: string): SaveNotePagePayload | null {
  try {
    const stored = window.localStorage.getItem(draftKey(pageId));
    if (!stored) return null;
    window.localStorage.removeItem(draftKey(pageId));
    return JSON.parse(stored) as SaveNotePagePayload;
  } catch {
    return null;
  }
}

// Other windows

type Message = { type: 'tree' } | { type: 'page'; pageId: string; revision: number };
const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('tiger.notes');

export const announce = (message: Message) => channel?.postMessage(message);

/** Keeps drafts when the window closes and follows the changes of other windows; returns the clean-up. */
export function watchWindows(onChanged: () => void): () => void {
  const onMessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    if (message.type === 'page') {
      const page = openPages.get(message.pageId);
      // With unsaved changes here, the next save reports the conflict.
      if (page && !page.saver.dirty && page.saver.revision < message.revision) page.reload();
    }
    onChanged();
  };
  channel?.addEventListener('message', onMessage);
  window.addEventListener('pagehide', keepDrafts);
  return () => {
    channel?.removeEventListener('message', onMessage);
    window.removeEventListener('pagehide', keepDrafts);
  };
}
