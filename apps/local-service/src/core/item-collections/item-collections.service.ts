import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { CollectionScope, CreateCollectionPayload, ItemCollection, UpdateCollectionPayload } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';

import { StorageService } from '../storage/storage.service';

/**
 * The collections that group what a module lists in the sidebar. Which one an item is in
 * is saved with the item, in a column that refers to this table.
 */
@Injectable()
export class ItemCollectionsService {
  constructor(private readonly storage: StorageService) {}

  private get db() {
    return this.storage.getDatabase();
  }

  list(scope: CollectionScope): ItemCollection[] {
    return this.db.prepare('SELECT id, name, color, sort_order AS sortOrder FROM item_collections WHERE scope = ? ORDER BY sort_order, name COLLATE NOCASE').all(scope) as ItemCollection[];
  }

  create(scope: CollectionScope, { name, color = null }: CreateCollectionPayload): ItemCollection {
    const id = randomUUID();
    this.db.prepare('INSERT INTO item_collections (id, scope, name, color, sort_order) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM item_collections WHERE scope = ?))').run(id, scope, name.trim(), color, scope);
    return this.get(scope, id);
  }

  update(scope: CollectionScope, id: string, { name, color, sortOrder }: UpdateCollectionPayload): ItemCollection {
    const current = this.get(scope, id);
    this.db.prepare('UPDATE item_collections SET name = ?, color = ?, sort_order = ? WHERE id = ?').run(name?.trim() ?? current.name, color === undefined ? current.color : color, sortOrder ?? current.sortOrder, id);
    return this.get(scope, id);
  }

  /** What is in it stays, in no collection. */
  remove(scope: CollectionScope, id: string): void {
    this.db.prepare('DELETE FROM item_collections WHERE id = ? AND scope = ?').run(id, scope);
  }

  /** The id to save with an item, once it is known to be one of this scope. */
  check(scope: CollectionScope, id: string | null | undefined): string | null {
    if (!id) return null;
    if (!this.list(scope).some((collection) => collection.id === id)) throw new BadRequestException('The collection was deleted.');
    return id;
  }

  private get(scope: CollectionScope, id: string): ItemCollection {
    const collection = this.list(scope).find((item) => item.id === id);
    if (!collection) throw new NotFoundException('The collection was deleted.');
    return collection;
  }
}
