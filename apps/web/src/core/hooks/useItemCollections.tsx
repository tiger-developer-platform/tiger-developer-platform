import type { CollectionScope, ItemCollection } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { errorMessage } from '../api/client';
import { itemCollectionsApi } from '../api/itemCollections';
import CollectionDialog from '../components/CollectionDialog';
import { moveToCollectionEntry } from '../lib/collections';
import { alertDialog, confirmDialog } from '../lib/dialogs';
import type { MenuEntry } from '../lib/menu';

interface Item {
  id: string;
  collectionId: string | null;
}

interface ItemCollectionsOptions {
  scope: CollectionScope;
  /** What is in them, such as "servers". */
  noun: string;
  items: Item[];
  /** Saves where an item is. */
  move: (itemId: string, collectionId: string | null) => Promise<unknown>;
  /** The items changed: they are in another collection now. */
  reload: () => Promise<unknown>;
}

export interface ItemCollections {
  collections: ItemCollection[];
  onNew: () => void;
  onEdit: (collection: { id: string }) => void;
  onDelete: (collection: { id: string }) => void;
  onMove: (itemId: string, collectionId: string | null) => void;
  onReorder: (ids: string[]) => void;
  /** "Move to Collection" for the menu of an item. */
  moveEntry: (item: Item) => MenuEntry;
  dialog: ReactNode;
}

/** The collections of a module's sidebar, and changing them. */
export function useItemCollections({ scope, noun, items, move, reload }: ItemCollectionsOptions): ItemCollections {
  const [collections, setCollections] = useState<ItemCollection[]>([]);
  /** `itemId`: what goes into the new collection. */
  const [dialog, setDialog] = useState<{ collection: ItemCollection | null; itemId?: string } | null>(null);

  const load = useCallback(() => itemCollectionsApi.list(scope).then(setCollections, () => undefined), [scope]);
  // Also when items come or go: the service may have been starting, or another window changed them.
  const count = items.length;
  useEffect(() => void load(), [load, count]);

  const run = async (action: () => Promise<unknown>, fallback: string) => {
    try {
      await action();
    } catch (error) {
      void alertDialog(errorMessage(error, fallback));
    }
    await Promise.all([load(), reload()]);
  };
  const onMove = (itemId: string, collectionId: string | null) => void run(() => move(itemId, collectionId), 'It could not be moved.');
  const find = ({ id }: { id: string }) => collections.find((collection) => collection.id === id);

  return {
    collections,
    onNew: () => setDialog({ collection: null }),
    onEdit: (collection) => setDialog({ collection: find(collection) ?? null }),
    onDelete: (chosen) =>
      void (async () => {
        const collection = find(chosen);
        if (!collection) return;
        const count = items.filter((item) => item.collectionId === collection.id).length;
        const message = `Delete the "${collection.name}" collection?${count ? `\n\nIts ${noun} (${count}) will be kept and moved to Ungrouped.` : ''}`;
        if (await confirmDialog({ message, confirmLabel: 'Delete', danger: true })) await run(() => itemCollectionsApi.remove(scope, collection.id), 'The collection could not be deleted.');
      })(),
    onMove,
    onReorder: (ids) => {
      const ordered = ids.flatMap((id) => find({ id }) ?? []);
      setCollections(ordered.map((collection, sortOrder) => ({ ...collection, sortOrder })));
      const changed = ordered.flatMap((collection, sortOrder) => (collection.sortOrder === sortOrder ? [] : [{ id: collection.id, sortOrder }]));
      void run(() => Promise.all(changed.map(({ id, sortOrder }) => itemCollectionsApi.update(scope, id, { sortOrder }))), 'The order could not be saved.');
    },
    moveEntry: (item) => moveToCollectionEntry(collections, find({ id: item.collectionId ?? '' })?.id ?? null, (collectionId) => onMove(item.id, collectionId), () => setDialog({ collection: null, itemId: item.id })),
    dialog: dialog && (
      <CollectionDialog
        mode={dialog.collection ? 'edit' : 'create'}
        noun={noun}
        initialName={dialog.collection?.name}
        initialColor={dialog.collection?.color}
        onClose={() => setDialog(null)}
        onSave={async (value) => {
          if (dialog.collection) await itemCollectionsApi.update(scope, dialog.collection.id, value);
          else {
            const created = await itemCollectionsApi.create(scope, value);
            if (dialog.itemId) await move(dialog.itemId, created.id);
          }
          setDialog(null);
          await Promise.all([load(), reload()]);
        }}
      />
    ),
  };
}
