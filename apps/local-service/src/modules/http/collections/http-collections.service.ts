import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  CreateHttpNodePayload,
  HttpCollection,
  HttpCollectionNode,
  HttpCollectionsTree,
  HttpImportItem,
  ImportHttpCollectionPayload,
  MoveHttpNodePayload,
  UpdateHttpCollectionSettingsPayload,
  UpdateHttpNodePayload,
} from '@tiger-developer-platform/contracts';

import { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { AuthSecrets } from '../variables/auth-secrets';
import { SecretVariables, storedVariables } from '../variables/secret-variables';

interface CollectionRow {
  id: string;
  name: string;
  variables_json: string;
  auth_json: string | null;
  script: string;
  position: number;
  created_at: string;
  updated_at: string;
}

interface NodeRow {
  id: string;
  collection_id: string;
  parent_id: string | null;
  kind: 'folder' | 'request';
  name: string;
  request_json: string | null;
  auth_json: string | null;
  script: string;
  position: number;
  updated_at: string;
}

/** Owner of a collection's secret variables in the credential store. */
const secretOwner = (collectionId: string) => `http-col-${collectionId}`;

/** Owners of auth secrets in the credential store. */
const nodeAuthOwner = (nodeId: string) => `node-${nodeId}`;
const collectionAuthOwner = (collectionId: string) => `col-${collectionId}`;

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

const authJson = (auth: Record<string, unknown> | null | undefined) => (auth ? JSON.stringify(auth) : null);

function parseRequest(json: string | null): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}


/** Most folders and requests one import may create. */
const IMPORT_LIMIT = 10_000;
/** Deepest folder nesting an import may have. */
const IMPORT_DEPTH = 32;

/** Copy name: "Users" → "Users copy". */
const copyName = (name: string) => `${name} copy`.slice(0, 200);

/** Saved HTTP requests in collections and folders (app database). */
@Injectable()
export class HttpCollectionsService {
  private readonly logger = new Logger(HttpCollectionsService.name);
  private readonly secrets: SecretVariables;
  private readonly authSecrets: AuthSecrets;
  private plainSecretsMoved = false;

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
  ) {
    this.secrets = new SecretVariables(credentials);
    this.authSecrets = new AuthSecrets(credentials);
  }

  /** The node with auth secrets read from the credential store. */
  private toNode(row: NodeRow): HttpCollectionNode {
    const owner = nodeAuthOwner(row.id);
    let request: Json | null = null;
    if (row.kind === 'request') {
      request = parseRequest(row.request_json) ?? {};
      if (isJson(request.auth)) request = { ...request, auth: this.authSecrets.load(owner, request.auth) };
    }
    return {
      id: row.id,
      collectionId: row.collection_id,
      parentId: row.parent_id,
      kind: row.kind,
      name: row.name,
      request,
      auth: row.kind === 'folder' ? this.authSecrets.load(owner, parseRequest(row.auth_json)) : null,
      script: row.kind === 'folder' ? (row.script ?? '') : '',
      position: row.position,
      updatedAt: row.updated_at,
    };
  }

  /** Request JSON to store, with the auth secrets encrypted. */
  private storedRequest(request: Json | null | undefined): string {
    const value = request ?? {};
    if (!isJson(value.auth)) return JSON.stringify(value);
    return JSON.stringify({ ...value, auth: this.authSecrets.save(value.auth) });
  }

  /**
   * Encrypts auth secrets that earlier versions saved in plain text (or in
   * the credential store), once per run. Rows stay as they are when the
   * credential store cannot be used.
   */
  private movePlainSecrets(): void {
    if (this.plainSecretsMoved) return;
    this.plainSecretsMoved = true;
    try {
      const collections = this.db
        .prepare('SELECT id, auth_json FROM http_collections WHERE auth_json IS NOT NULL')
        .all() as Array<Pick<CollectionRow, 'id' | 'auth_json'>>;
      for (const row of collections) {
        const auth = parseRequest(row.auth_json);
        if (!this.authSecrets.needsMigration(auth)) continue;
        const owner = collectionAuthOwner(row.id);
        this.db
          .prepare('UPDATE http_collections SET auth_json = ? WHERE id = ?')
          .run(authJson(this.authSecrets.save(this.authSecrets.load(owner, auth))), row.id);
        this.authSecrets.removeLegacy(owner);
      }
      const nodes = this.db
        .prepare('SELECT id, kind, request_json, auth_json FROM http_nodes')
        .all() as Array<Pick<NodeRow, 'id' | 'kind' | 'request_json' | 'auth_json'>>;
      for (const row of nodes) {
        if (row.kind === 'folder') {
          const auth = parseRequest(row.auth_json);
          if (!this.authSecrets.needsMigration(auth)) continue;
          this.db
            .prepare('UPDATE http_nodes SET auth_json = ? WHERE id = ?')
            .run(authJson(this.authSecrets.save(this.authSecrets.load(nodeAuthOwner(row.id), auth))), row.id);
          this.authSecrets.removeLegacy(nodeAuthOwner(row.id));
        } else {
          const request = parseRequest(row.request_json);
          if (!request || !this.authSecrets.needsMigration(request.auth) || !isJson(request.auth)) continue;
          const auth = this.authSecrets.load(nodeAuthOwner(row.id), request.auth);
          this.db
            .prepare('UPDATE http_nodes SET request_json = ? WHERE id = ?')
            .run(this.storedRequest({ ...request, auth }), row.id);
          this.authSecrets.removeLegacy(nodeAuthOwner(row.id));
        }
      }
    } catch (error) {
      this.logger.warn(`Saved auth secrets could not be moved to the credential store: ${String(error)}`);
    }
  }

  /** The collection with secret variable values read from the credential store. */
  private toCollection(row: CollectionRow): HttpCollection {
    return {
      id: row.id,
      name: row.name,
      variables: this.secrets.load(secretOwner(row.id), storedVariables(row.variables_json)),
      auth: this.authSecrets.load(collectionAuthOwner(row.id), parseRequest(row.auth_json)),
      script: row.script ?? '',
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private get db() {
    return this.storage.getDatabase();
  }

  tree(): HttpCollectionsTree {
    this.movePlainSecrets();
    const collections = this.db
      .prepare('SELECT * FROM http_collections ORDER BY position, created_at')
      .all() as CollectionRow[];
    const nodes = this.db
      .prepare('SELECT * FROM http_nodes ORDER BY collection_id, parent_id, position, created_at')
      .all() as NodeRow[];
    return {
      collections: collections.map((row) => this.toCollection(row)),
      nodes: nodes.map((row) => this.toNode(row)),
    };
  }

  // -------------------------------------------------------------------------
  // Collections
  // -------------------------------------------------------------------------

  private collectionRow(id: string): CollectionRow {
    const row = this.db.prepare('SELECT * FROM http_collections WHERE id = ?').get(id) as CollectionRow | undefined;
    if (!row) throw new NotFoundException('Collection not found.');
    return row;
  }

  createCollection(name: string): HttpCollection {
    const id = randomUUID();
    const { next } = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM http_collections').get() as {
      next: number;
    };
    this.db.prepare('INSERT INTO http_collections (id, name, position) VALUES (?, ?, ?)').run(id, name.trim(), next);
    return this.toCollection(this.collectionRow(id));
  }

  renameCollection(id: string, name: string): HttpCollection {
    this.collectionRow(id);
    this.db
      .prepare('UPDATE http_collections SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(name.trim(), id);
    return this.toCollection(this.collectionRow(id));
  }

  /** Replaces the collection's variables (secrets to the credential store), auth and (when given) pre-request script. */
  updateCollectionSettings(id: string, payload: UpdateHttpCollectionSettingsPayload): HttpCollection {
    const row = this.collectionRow(id);
    const stored = this.secrets.save(secretOwner(id), payload.variables, storedVariables(row.variables_json));
    this.db
      .prepare(
        'UPDATE http_collections SET variables_json = ?, auth_json = ?, script = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      )
      .run(JSON.stringify(stored), authJson(this.authSecrets.save(payload.auth)), payload.script ?? row.script ?? '', id);
    return this.toCollection(this.collectionRow(id));
  }

  /** Deletes the collection with its folders and requests. */
  deleteCollection(id: string): void {
    const row = this.collectionRow(id);
    const nodeIds = this.db.prepare('SELECT id FROM http_nodes WHERE collection_id = ?').all(id) as Array<{ id: string }>;
    this.db.prepare('DELETE FROM http_collections WHERE id = ?').run(id);
    this.secrets.removeLegacy(secretOwner(id), storedVariables(row.variables_json));
    this.deleteOAuthTokens([collectionAuthOwner(id), ...nodeIds.map((node) => nodeAuthOwner(node.id))]);
  }

  /** Creates a collection with its folders and requests, all or nothing. */
  importCollection(payload: ImportHttpCollectionPayload): HttpCollection {
    let count = 0;
    const check = (items: HttpImportItem[], depth: number) => {
      if (depth > IMPORT_DEPTH) throw new BadRequestException(`Folders are nested more than ${IMPORT_DEPTH} levels deep.`);
      for (const item of items) {
        count += 1;
        if (item.kind === 'request' && item.children?.length) {
          throw new BadRequestException('A request cannot contain other items.');
        }
        check(item.children ?? [], depth + 1);
      }
    };
    check(payload.items, 1);
    if (count > IMPORT_LIMIT) throw new BadRequestException(`A collection can import at most ${IMPORT_LIMIT} items.`);

    const insert = this.db.prepare(
      `INSERT INTO http_nodes (id, collection_id, parent_id, kind, name, request_json, auth_json, script, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const created = this.db.transaction(() => {
      const collection = this.createCollection(payload.name);
      if (payload.auth) {
        this.db
          .prepare('UPDATE http_collections SET auth_json = ? WHERE id = ?')
          .run(authJson(this.authSecrets.save(payload.auth)), collection.id);
      }
      if (payload.script) this.db.prepare('UPDATE http_collections SET script = ? WHERE id = ?').run(payload.script, collection.id);
      const add = (items: HttpImportItem[], parentId: string | null) =>
        items.forEach((item, position) => {
          const id = randomUUID();
          insert.run(
            id,
            collection.id,
            parentId,
            item.kind,
            item.name.trim(),
            item.kind === 'request' ? this.storedRequest(item.request) : null,
            item.kind === 'folder' ? authJson(this.authSecrets.save(item.auth)) : null,
            item.kind === 'folder' ? (item.script ?? '') : '',
            position,
          );
          if (item.kind === 'folder') add(item.children ?? [], id);
        });
      add(payload.items, null);
      return collection;
    })();
    // Secret variables go to the credential store once the rows exist.
    return payload.variables?.length
      ? this.updateCollectionSettings(created.id, { variables: payload.variables, auth: payload.auth ?? null, script: payload.script ?? '' })
      : this.toCollection(this.collectionRow(created.id));
  }

  // -------------------------------------------------------------------------
  // Folders and requests
  // -------------------------------------------------------------------------

  private nodeRow(id: string): NodeRow {
    const row = this.db.prepare('SELECT * FROM http_nodes WHERE id = ?').get(id) as NodeRow | undefined;
    if (!row) throw new NotFoundException('Request or folder not found.');
    return row;
  }

  /** Checks that `parentId` is a folder of the collection (null: the top). */
  private assertParent(collectionId: string, parentId: string | null): void {
    this.collectionRow(collectionId);
    if (parentId === null) return;
    const parent = this.nodeRow(parentId);
    if (parent.kind !== 'folder' || parent.collection_id !== collectionId) {
      throw new BadRequestException('Requests can only be placed in a folder of the same collection.');
    }
  }

  private siblings(collectionId: string, parentId: string | null): NodeRow[] {
    return this.db
      .prepare(
        `SELECT * FROM http_nodes
         WHERE collection_id = ? AND parent_id IS ?
         ORDER BY position, created_at`,
      )
      .all(collectionId, parentId) as NodeRow[];
  }

  private renumber(ids: string[]): void {
    const update = this.db.prepare('UPDATE http_nodes SET position = ? WHERE id = ?');
    ids.forEach((id, index) => update.run(index, id));
  }

  createNode(payload: CreateHttpNodePayload): HttpCollectionNode {
    const parentId = payload.parentId ?? null;
    this.assertParent(payload.collectionId, parentId);
    const id = randomUUID();
    const position = this.siblings(payload.collectionId, parentId).length;
    this.db
      .prepare(
        `INSERT INTO http_nodes (id, collection_id, parent_id, kind, name, request_json, position)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        payload.collectionId,
        parentId,
        payload.kind,
        payload.name.trim(),
        payload.kind === 'request' ? this.storedRequest(payload.request) : null,
        position,
      );
    return this.toNode(this.nodeRow(id));
  }

  updateNode(id: string, payload: UpdateHttpNodePayload): HttpCollectionNode {
    const row = this.nodeRow(id);
    if (payload.request !== undefined && row.kind !== 'request') {
      throw new BadRequestException('Only requests have request details.');
    }
    if (payload.auth !== undefined && row.kind !== 'folder') {
      throw new BadRequestException('Only folders have their own auth; requests keep theirs in the request.');
    }
    if (payload.script !== undefined && row.kind !== 'folder') {
      throw new BadRequestException('Only folders have their own script; requests keep theirs in the request.');
    }
    this.db
      .prepare(
        `UPDATE http_nodes
         SET name = COALESCE(?, name),
             request_json = COALESCE(?, request_json),
             auth_json = CASE WHEN ? THEN ? ELSE auth_json END,
             script = COALESCE(?, script),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
      )
      .run(
        payload.name?.trim() ?? null,
        payload.request ? this.storedRequest(payload.request) : null,
        payload.auth !== undefined ? 1 : 0,
        payload.auth !== undefined ? authJson(this.authSecrets.save(payload.auth)) : null,
        payload.script ?? null,
        id,
      );
    return this.toNode(this.nodeRow(id));
  }

  /** Moves a node (with what is in it) to another folder or collection. */
  moveNode(id: string, payload: MoveHttpNodePayload): HttpCollectionNode {
    const row = this.nodeRow(id);
    const parentId = payload.parentId ?? null;
    this.assertParent(payload.collectionId, parentId);

    // A folder cannot go into itself or one of its own folders.
    for (let current = parentId; current !== null; current = this.nodeRow(current).parent_id) {
      if (current === id) throw new BadRequestException('A folder cannot be moved into itself.');
    }

    this.db.transaction(() => {
      const subtree = this.subtreeIds(id);
      if (row.collection_id !== payload.collectionId) {
        const update = this.db.prepare('UPDATE http_nodes SET collection_id = ? WHERE id = ?');
        for (const nodeId of subtree) update.run(payload.collectionId, nodeId);
      }
      this.db.prepare('UPDATE http_nodes SET parent_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(parentId, id);

      const others = this.siblings(payload.collectionId, parentId)
        .map((sibling) => sibling.id)
        .filter((siblingId) => siblingId !== id);
      const index = Math.min(Math.max(payload.index ?? others.length, 0), others.length);
      others.splice(index, 0, id);
      this.renumber(others);
      if (row.collection_id !== payload.collectionId || row.parent_id !== parentId) {
        this.renumber(this.siblings(row.collection_id, row.parent_id).map((sibling) => sibling.id));
      }
    })();
    return this.toNode(this.nodeRow(id));
  }

  /** OAuth tokens belong to the auth's owner and go with it. */
  private deleteOAuthTokens(owners: string[]): void {
    const remove = this.db.prepare('DELETE FROM http_oauth_tokens WHERE owner = ?');
    for (const owner of owners) remove.run(owner);
  }

  /** The node and everything in it (depth first). */
  private subtreeIds(id: string): string[] {
    const children = this.db.prepare('SELECT id FROM http_nodes WHERE parent_id = ? ORDER BY position').all(id) as Array<{
      id: string;
    }>;
    return [id, ...children.flatMap((child) => this.subtreeIds(child.id))];
  }

  /** Copies a request, or a folder with everything in it, right after the original. */
  duplicateNode(id: string): HttpCollectionNode {
    const row = this.nodeRow(id);
    const insert = this.db.prepare(
      `INSERT INTO http_nodes (id, collection_id, parent_id, kind, name, request_json, auth_json, script, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const copy = (source: NodeRow, parentId: string | null, name: string, position: number): string => {
      const newId = randomUUID();
      insert.run(newId, source.collection_id, parentId, source.kind, name, source.request_json, source.auth_json, source.script ?? '', position);
      const children = this.db
        .prepare('SELECT * FROM http_nodes WHERE parent_id = ? ORDER BY position, created_at')
        .all(source.id) as NodeRow[];
      children.forEach((child, index) => copy(child, newId, child.name, index));
      return newId;
    };

    let copyId = '';
    this.db.transaction(() => {
      copyId = copy(row, row.parent_id, copyName(row.name), row.position + 1);
      const order = this.siblings(row.collection_id, row.parent_id)
        .map((sibling) => sibling.id)
        .filter((siblingId) => siblingId !== copyId);
      order.splice(order.indexOf(id) + 1, 0, copyId);
      this.renumber(order);
    })();
    return this.toNode(this.nodeRow(copyId));
  }

  /** Deletes a request, or a folder with everything in it. */
  deleteNode(id: string): void {
    const row = this.nodeRow(id);
    const removed = this.subtreeIds(id);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM http_nodes WHERE id = ?').run(id);
      this.renumber(this.siblings(row.collection_id, row.parent_id).map((sibling) => sibling.id));
    })();
    this.deleteOAuthTokens(removed.map(nodeAuthOwner));
  }
}
