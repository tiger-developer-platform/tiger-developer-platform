import type { MenuEntry } from './menu';

/** dataTransfer types for drag and drop in the sidebar. */
export const ITEM_DRAG_TYPE = 'application/x-tiger-item';
export const COLLECTION_DRAG_TYPE = 'application/x-tiger-collection';

/** What the sidebar needs to know of a collection. */
export interface SidebarCollection {
  id: string;
  name: string;
  color: string | null;
}

/** "Move to Collection" in the menu of an item. */
export function moveToCollectionEntry(collections: SidebarCollection[], current: string | null, onMove: (collectionId: string | null) => void, onNew?: () => void): MenuEntry {
  const choice = (id: string | null, label: string): MenuEntry => ({
    label,
    checked: current === id,
    onSelect: () => {
      if (current !== id) onMove(id);
    },
  });
  return {
    label: 'Move to Collection',
    submenu: [choice(null, 'No collection'), ...collections.map(({ id, name }) => choice(id, name)), ...(onNew ? [{ separator: true as const }, { label: 'New Collection…', onSelect: onNew }] : [])],
    onSelect: () => undefined,
  };
}
