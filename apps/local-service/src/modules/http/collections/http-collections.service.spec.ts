import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { CredentialService } from '../../../core/credentials/credential.service';
import { StorageService } from '../../../core/storage/storage.service';
import { HttpCollectionsService } from './http-collections.service';

describe('HttpCollectionsService', () => {
  let directory: string;
  let storage: StorageService;
  let service: HttpCollectionsService;
  const originalDataDir = process.env.TIGER_DATA_DIR;
  const secrets = new Map<string, string>();
  const credentials = {
    saveSecret: (account: string, secret: string) => secrets.set(account, secret),
    getSecret: (account: string) => secrets.get(account) ?? null,
    deleteSecret: (account: string) => secrets.delete(account),
  } as unknown as CredentialService;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-http-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    secrets.clear();
    service = new HttpCollectionsService(storage, credentials);
  });

  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const names = (collectionId: string, parentId: string | null) =>
    service
      .tree()
      .nodes.filter((node) => node.collectionId === collectionId && node.parentId === parentId)
      .map((node) => node.name);

  it('keeps folders and requests in order', () => {
    const api = service.createCollection(' API ');
    const users = service.createNode({ collectionId: api.id, kind: 'folder', name: 'Users' });
    service.createNode({ collectionId: api.id, parentId: users.id, kind: 'request', name: 'List', request: { method: 'GET' } });
    service.createNode({ collectionId: api.id, kind: 'request', name: 'Health', request: { url: '/health' } });

    const tree = service.tree();
    expect(tree.collections.map((collection) => collection.name)).toEqual(['API']);
    expect(names(api.id, null)).toEqual(['Users', 'Health']);
    expect(names(api.id, users.id)).toEqual(['List']);
    expect(tree.nodes.find((node) => node.name === 'List')?.request).toEqual({ method: 'GET' });
    expect(tree.nodes.find((node) => node.name === 'Users')?.request).toBeNull();
  });

  it('updates, moves and refuses moving a folder into itself', () => {
    const api = service.createCollection('API');
    const other = service.createCollection('Other');
    const folder = service.createNode({ collectionId: api.id, kind: 'folder', name: 'Folder' });
    const inner = service.createNode({ collectionId: api.id, parentId: folder.id, kind: 'folder', name: 'Inner' });
    const request = service.createNode({ collectionId: api.id, kind: 'request', name: 'Get', request: {} });

    expect(service.updateNode(request.id, { name: 'Get one', request: { url: 'x' } }).request).toEqual({ url: 'x' });

    service.moveNode(request.id, { collectionId: api.id, parentId: null, index: 0 });
    expect(names(api.id, null)).toEqual(['Get one', 'Folder']);

    expect(() => service.moveNode(folder.id, { collectionId: api.id, parentId: inner.id })).toThrow('into itself');
    expect(() => service.moveNode(request.id, { collectionId: api.id, parentId: request.id })).toThrow('folder');

    // Moving a folder to another collection takes what is in it along.
    service.moveNode(folder.id, { collectionId: other.id, parentId: null });
    expect(names(other.id, null)).toEqual(['Folder']);
    expect(service.tree().nodes.find((node) => node.id === inner.id)?.collectionId).toBe(other.id);
  });

  it('duplicates folders with their contents and deletes them', () => {
    const api = service.createCollection('API');
    const folder = service.createNode({ collectionId: api.id, kind: 'folder', name: 'Users' });
    service.createNode({ collectionId: api.id, parentId: folder.id, kind: 'request', name: 'List', request: { a: 1 } });
    service.createNode({ collectionId: api.id, kind: 'request', name: 'Last', request: {} });

    const copy = service.duplicateNode(folder.id);
    expect(names(api.id, null)).toEqual(['Users', 'Users copy', 'Last']);
    expect(names(api.id, copy.id)).toEqual(['List']);

    service.deleteNode(folder.id);
    expect(names(api.id, null)).toEqual(['Users copy', 'Last']);
    expect(service.tree().nodes).toHaveLength(3);

    service.deleteCollection(api.id);
    expect(service.tree()).toEqual({ collections: [], nodes: [] });
  });

  it('imports a collection with nested folders in one step', () => {
    const imported = service.importCollection({
      name: 'Petstore',
      items: [
        { kind: 'folder', name: 'Pets', children: [{ kind: 'request', name: 'List', request: { url: '/pets' } }] },
        { kind: 'request', name: 'Health', request: { url: '/health' } },
      ],
    });
    const pets = service.tree().nodes.find((node) => node.name === 'Pets');
    expect(names(imported.id, null)).toEqual(['Pets', 'Health']);
    expect(names(imported.id, pets!.id)).toEqual(['List']);
    expect(service.tree().nodes.find((node) => node.name === 'List')?.request).toEqual({ url: '/pets' });
  });

  it('imports nothing when the items are invalid', () => {
    expect(() =>
      service.importCollection({
        name: 'Broken',
        items: [{ kind: 'request', name: 'R', children: [{ kind: 'request', name: 'Inner' }] }],
      }),
    ).toThrow('cannot contain');
    expect(service.tree().collections).toEqual([]);
  });

  it('keeps collection variables (secrets encrypted) and auth', () => {
    const api = service.createCollection('API');
    expect(api.variables).toEqual([]);
    expect(api.auth).toBeNull();

    const variables = [
      { id: 'v1', name: 'base', value: 'https://api.test', enabled: true, secret: false },
      { id: 'v2', name: 'token', value: 's3cret', enabled: true, secret: true },
    ];
    const updated = service.updateCollectionSettings(api.id, { variables, auth: { type: 'bearer', token: '{{token}}' } });
    expect(updated.variables).toEqual(variables);
    expect(updated.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    const row = storage.getDatabase().prepare('SELECT variables_json FROM http_collections').get() as { variables_json: string };
    expect(row.variables_json).not.toContain('s3cret');
    expect(service.tree().collections[0].variables).toEqual(variables);
    service.deleteCollection(api.id);
    expect(service.tree().collections).toEqual([]);
  });

  it('gives folders their own auth and keeps it when duplicating', () => {
    const api = service.createCollection('API');
    const folder = service.createNode({ collectionId: api.id, kind: 'folder', name: 'Admin' });
    const request = service.createNode({ collectionId: api.id, kind: 'request', name: 'R', request: {} });
    expect(folder.auth).toBeNull();

    expect(service.updateNode(folder.id, { auth: { type: 'basic', username: 'a' } }).auth).toEqual({ type: 'basic', username: 'a' });
    expect(service.updateNode(folder.id, { name: 'Admins' }).auth).toEqual({ type: 'basic', username: 'a' });
    expect(service.duplicateNode(folder.id).auth).toEqual({ type: 'basic', username: 'a' });
    expect(service.updateNode(folder.id, { auth: null }).auth).toBeNull();
    expect(() => service.updateNode(request.id, { auth: { type: 'none' } })).toThrow('Only folders');
  });

  it('imports collection variables, auth and folder auth', () => {
    const imported = service.importCollection({
      name: 'Shop',
      auth: { type: 'bearer', token: 't' },
      variables: [{ id: 'k', name: 'key', value: 'v', enabled: true, secret: true }],
      items: [{ kind: 'folder', name: 'Admin', auth: { type: 'none' }, children: [] }],
    });
    expect(imported.auth).toEqual({ type: 'bearer', token: 't' });
    expect(imported.variables[0].value).toBe('v');
    expect(service.tree().collections[0].variables[0].value).toBe('v');
    expect(service.tree().nodes[0].auth).toEqual({ type: 'none' });
  });

  /** What the database holds for a node (secrets should be empty there). */
  const storedNode = (id: string) =>
    storage.getDatabase().prepare('SELECT request_json, auth_json FROM http_nodes WHERE id = ?').get(id) as {
      request_json: string | null;
      auth_json: string | null;
    };

  it('keeps pre-request scripts of collections and folders', () => {
    const api = service.createCollection('API');
    expect(api.script).toBe('');
    const folder = service.createNode({ collectionId: api.id, kind: 'folder', name: 'Users' });
    const request = service.createNode({ collectionId: api.id, kind: 'request', name: 'List', request: {} });

    // Settings saved without a script keep the one there is.
    service.updateCollectionSettings(api.id, { variables: [], auth: null, script: 'pm.environment.set("a", 1);' });
    expect(service.updateCollectionSettings(api.id, { variables: [], auth: null }).script).toBe('pm.environment.set("a", 1);');

    expect(service.updateNode(folder.id, { script: 'console.log(1);' }).script).toBe('console.log(1);');
    expect(service.updateNode(folder.id, { name: 'People' }).script).toBe('console.log(1);');
    expect(() => service.updateNode(request.id, { script: 'x' })).toThrow('Only folders');
    expect(service.duplicateNode(folder.id).script).toBe('console.log(1);');

    const imported = service.importCollection({
      name: 'Imported',
      script: 'collection();',
      items: [{ kind: 'folder', name: 'F', script: 'folder();', children: [{ kind: 'request', name: 'R', request: {} }] }],
    });
    expect(imported.script).toBe('collection();');
    const tree = service.tree();
    expect(tree.nodes.find((node) => node.collectionId === imported.id && node.kind === 'folder')?.script).toBe('folder();');
    expect(tree.nodes.find((node) => node.collectionId === imported.id && node.kind === 'request')?.script).toBe('');
  });

  it('keeps auth secrets encrypted, not in plain text', () => {
    const jwt = `eyJ${'a'.repeat(3000)}`;
    const api = service.createCollection('API');
    const request = service.createNode({
      collectionId: api.id,
      kind: 'request',
      name: 'Me',
      request: { url: '/me', auth: { type: 'bearer', token: jwt, password: '{{pw}}', keyValue: '' } },
    });
    expect(request.request?.auth).toEqual({ type: 'bearer', token: jwt, password: '{{pw}}', keyValue: '' });
    expect(storedNode(request.id).request_json).not.toContain(jwt);
    expect(storedNode(request.id).request_json).toContain('{{pw}}');
    expect(storedNode(request.id).request_json).toContain('"secrets":"v1:');

    const folder = service.createNode({ collectionId: api.id, kind: 'folder', name: 'F' });
    service.updateNode(folder.id, { auth: { type: 'apikey', keyName: 'X-Key', keyValue: 'api-key-value-1', keyIn: 'header' } });
    expect(storedNode(folder.id).auth_json).not.toContain('api-key-value-1');
    service.updateCollectionSettings(api.id, { variables: [], auth: { type: 'oauth2', clientSecret: 'cs', password: 'pw' } });
    const collectionRow = storage.getDatabase().prepare('SELECT auth_json FROM http_collections WHERE id = ?').get(api.id) as {
      auth_json: string;
    };
    expect(collectionRow.auth_json).not.toMatch(/"cs"|"pw"/);

    const tree = service.tree();
    expect(tree.collections[0].auth).toEqual({ type: 'oauth2', clientSecret: 'cs', password: 'pw' });
    expect(tree.nodes.find((node) => node.id === folder.id)?.auth).toEqual({
      type: 'apikey',
      keyName: 'X-Key',
      keyValue: 'api-key-value-1',
      keyIn: 'header',
    });
    expect([...secrets.keys()]).toEqual(['http-vault-key']);
  });

  it('copies auth secrets with duplicates and deletes OAuth tokens with their owners', () => {
    const api = service.createCollection('API');
    const folder = service.createNode({ collectionId: api.id, kind: 'folder', name: 'F' });
    const request = service.createNode({
      collectionId: api.id,
      parentId: folder.id,
      kind: 'request',
      name: 'R',
      request: { auth: { type: 'bearer', token: 'abc' } },
    });
    const copy = service.duplicateNode(folder.id);
    const copied = service.tree().nodes.find((node) => node.parentId === copy.id);
    expect(copied?.request?.auth).toEqual({ type: 'bearer', token: 'abc' });

    const db = storage.getDatabase();
    const addToken = db.prepare("INSERT INTO http_oauth_tokens (owner, data) VALUES (?, 'x')");
    addToken.run(`node-${request.id}`);
    addToken.run(`node-${copied?.id}`);
    addToken.run(`col-${api.id}`);
    const owners = () => (db.prepare('SELECT owner FROM http_oauth_tokens ORDER BY owner').all() as Array<{ owner: string }>).map((row) => row.owner);

    service.deleteNode(folder.id);
    expect(owners()).toEqual([`col-${api.id}`, `node-${copied?.id}`].sort());
    service.deleteCollection(api.id);
    expect(owners()).toEqual([]);
  });

  it('encrypts auth secrets saved in plain text or in the credential store by earlier versions', () => {
    const api = service.createCollection('API');
    const db = storage.getDatabase();
    const insert = db.prepare(
      `INSERT INTO http_nodes (id, collection_id, parent_id, kind, name, request_json, position)
       VALUES (?, ?, NULL, 'request', ?, ?, 0)`,
    );
    insert.run('old', api.id, 'Old', JSON.stringify({ url: '/x', auth: { type: 'bearer', token: 'plain' } }));
    insert.run('kept', api.id, 'Kept', JSON.stringify({ auth: { type: 'bearer', token: '', secretsStored: true } }));
    secrets.set('http-auth-node-kept', JSON.stringify({ token: 'in-keychain' }));
    db.prepare('UPDATE http_collections SET auth_json = ? WHERE id = ?').run(
      JSON.stringify({ type: 'basic', username: 'u', password: 'p' }),
      api.id,
    );

    const tree = service.tree();
    expect(tree.nodes.find((node) => node.id === 'old')?.request?.auth).toEqual({ type: 'bearer', token: 'plain' });
    expect(tree.nodes.find((node) => node.id === 'kept')?.request?.auth).toEqual({ type: 'bearer', token: 'in-keychain' });
    expect(tree.collections[0].auth).toEqual({ type: 'basic', username: 'u', password: 'p' });
    expect(storedNode('old').request_json).not.toContain('plain');
    expect(storedNode('kept').request_json).not.toContain('secretsStored');
    expect(secrets.has('http-auth-node-kept')).toBe(false);
  });

  it('encrypts imported auth secrets', () => {
    const imported = service.importCollection({
      name: 'I',
      auth: { type: 'bearer', token: 'col' },
      items: [
        { kind: 'folder', name: 'F', auth: { type: 'apikey', keyName: 'k', keyValue: 'fold', keyIn: 'query' }, children: [] },
        { kind: 'request', name: 'R', request: { auth: { type: 'basic', username: 'u', password: 'req' } } },
      ],
    });
    const rows = storage.getDatabase().prepare('SELECT request_json, auth_json FROM http_nodes').all();
    expect(JSON.stringify(rows)).not.toMatch(/fold|req"/);
    const tree = service.tree();
    expect(tree.collections.find((collection) => collection.id === imported.id)?.auth).toEqual({ type: 'bearer', token: 'col' });
    expect(tree.nodes.find((node) => node.name === 'R')?.request?.auth).toEqual({ type: 'basic', username: 'u', password: 'req' });
  });
});
