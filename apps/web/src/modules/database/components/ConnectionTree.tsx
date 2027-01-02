import type { ConnectionCollection, ConnectionProfile } from '@tiger-developer-platform/contracts';

import CollectionSections from '../../../core/components/CollectionSections';
import DatabaseExplorer, { type DatabaseExplorerProps } from './DatabaseExplorer';

interface ConnectionTreeProps
  extends Omit<DatabaseExplorerProps, 'connections'> {
  collections: ConnectionCollection[];
  /** Connections filtered by the search. */
  connections: ConnectionProfile[];
  /** While searching, empty collections are hidden and all others shown expanded. */
  searching: boolean;
  onAddConnection: (collectionId: string | null) => void;
  onEditCollection: (collection: ConnectionCollection) => void;
  onDeleteCollection: (collection: ConnectionCollection) => void;
  onMoveConnection: (connectionId: string, collectionId: string | null) => void;
  onReorderCollections: (orderedIds: string[]) => void;
  /** Creates a new collection and moves the connection into it. */
  onNewCollectionFor: (connectionId: string) => void;
  /** Opens the export dialog with the collection's connections selected. */
  onExportCollection?: (collectionId: string) => void;
}

/** The connections, grouped by collection. */
export default function ConnectionTree({
  collections,
  connections,
  searching,
  onAddConnection,
  onEditCollection,
  onDeleteCollection,
  onMoveConnection,
  onReorderCollections,
  onNewCollectionFor,
  onExportCollection,
  ...props
}: ConnectionTreeProps) {
  const { reveal, openConnections } = props;
  const withCollection = (action: (collection: ConnectionCollection) => void) => ({ id }: { id: string }) => {
    const collection = collections.find((item) => item.id === id);
    if (collection) action(collection);
  };

  return (
    <CollectionSections
      collections={collections}
      items={connections}
      collectionOf={(connection) => connection.collection_id}
      noun="connection"
      storageKey="tiger.collapsedCollections"
      searching={searching}
      reveal={reveal ? { id: reveal.connectionId, nonce: reveal.nonce } : null}
      isActive={(connection) => openConnections.has(connection.id)}
      onAdd={onAddConnection}
      onEdit={withCollection(onEditCollection)}
      onDelete={withCollection(onDeleteCollection)}
      onMove={onMoveConnection}
      onReorder={onReorderCollections}
      extraMenu={onExportCollection && (({ id }) => [{ label: 'Export Collection…', onSelect: () => onExportCollection(id) }])}
    >
      {(items) => <DatabaseExplorer connections={items} collections={collections} onMoveConnection={onMoveConnection} onNewCollectionFor={onNewCollectionFor} {...props} />}
    </CollectionSections>
  );
}
