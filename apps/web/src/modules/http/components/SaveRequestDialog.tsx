import { useMemo, useState } from 'react';
import type { HttpCollectionsTree } from '@tiger-developer-platform/contracts';

import Modal, { inputClass, labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Save } from '../../../core/icons';

export interface SaveTarget {
  name: string;
  /** An existing collection, or null with `newCollection` set. */
  collectionId: string | null;
  newCollection: string;
  parentId: string | null;
}

interface SaveRequestDialogProps {
  tree: HttpCollectionsTree;
  initialName: string;
  /** Collection and folder to start with (e.g. the last used). */
  initialCollectionId?: string | null;
  onSave: (target: SaveTarget) => void;
  onCancel: () => void;
}

const NEW_COLLECTION = '__new__';

/** Asks where to save a request: name, collection (or a new one) and folder. */
export default function SaveRequestDialog({ tree, initialName, initialCollectionId, onSave, onCancel }: SaveRequestDialogProps) {
  const [name, setName] = useState(initialName);
  const [collectionId, setCollectionId] = useState<string>(
    initialCollectionId && tree.collections.some((item) => item.id === initialCollectionId)
      ? initialCollectionId
      : (tree.collections[0]?.id ?? NEW_COLLECTION),
  );
  const [newCollection, setNewCollection] = useState(tree.collections.length === 0 ? 'My Collection' : '');
  const [parentId, setParentId] = useState<string | null>(null);

  /** Folders of the chosen collection, depth first, with their depth. */
  const folders = useMemo(() => {
    const list: Array<{ id: string; name: string; depth: number }> = [];
    const walk = (parent: string | null, depth: number) => {
      for (const node of tree.nodes
        .filter((item) => item.collectionId === collectionId && item.parentId === parent && item.kind === 'folder')
        .sort((a, b) => a.position - b.position)) {
        list.push({ id: node.id, name: node.name, depth });
        walk(node.id, depth + 1);
      }
    };
    walk(null, 0);
    return list;
  }, [tree, collectionId]);

  const creating = collectionId === NEW_COLLECTION;
  const valid = name.trim() && (!creating || newCollection.trim());

  return (
    <Modal
      title="Save request"
      icon={<Save size={18} />}
      onClose={onCancel}
      footer={
        <>
          <button type="button" onClick={onCancel} className={secondaryButtonClass}>
            Cancel
          </button>
          <button type="submit" form="save-request-form" disabled={!valid} className={primaryButtonClass}>
            Save
          </button>
        </>
      }
    >
      <form
        id="save-request-form"
        className="space-y-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          onSave({
            name: name.trim(),
            collectionId: creating ? null : collectionId,
            newCollection: newCollection.trim(),
            parentId: creating ? null : parentId,
          });
        }}
      >
        <div>
          <label className={labelClass} htmlFor="save-request-name">
            Name
          </label>
          <input
            id="save-request-name"
            autoFocus
            value={name}
            maxLength={200}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="save-request-collection">
            Collection
          </label>
          <select
            id="save-request-collection"
            value={collectionId}
            onChange={(event) => {
              setCollectionId(event.target.value);
              setParentId(null);
            }}
            className={inputClass}
          >
            {tree.collections.map((collection) => (
              <option key={collection.id} value={collection.id}>
                {collection.name}
              </option>
            ))}
            <option value={NEW_COLLECTION}>New collection…</option>
          </select>
        </div>
        {creating ? (
          <div>
            <label className={labelClass} htmlFor="save-request-new-collection">
              New collection name
            </label>
            <input
              id="save-request-new-collection"
              value={newCollection}
              maxLength={200}
              onChange={(event) => setNewCollection(event.target.value)}
              className={inputClass}
            />
          </div>
        ) : (
          folders.length > 0 && (
            <div>
              <label className={labelClass} htmlFor="save-request-folder">
                Folder
              </label>
              <select
                id="save-request-folder"
                value={parentId ?? ''}
                onChange={(event) => setParentId(event.target.value || null)}
                className={inputClass}
              >
                <option value="">(Top of the collection)</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {`${'\u00a0\u00a0\u00a0'.repeat(folder.depth)}${folder.name}`}
                  </option>
                ))}
              </select>
            </div>
          )
        )}
      </form>
    </Modal>
  );
}
