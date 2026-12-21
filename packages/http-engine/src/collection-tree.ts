import type { HttpCollection, HttpCollectionNode } from '@tiger-developer-platform/contracts';

import { createAuth, type HttpRequestDraft, type RequestAuth } from './request.ts';
import type { ScriptSource } from './script.ts';

/*
 * What a saved request takes from the collection and folders it is in.
 */

export interface InheritedAuthOf {
  auth: RequestAuth | null;
  /** The folder that sets it, or null for the collection. */
  folder: HttpCollectionNode | null;
  /** Key of its OAuth tokens: "node-<folder id>" or "col-<collection id>". */
  owner: string;
}

/** Folders a node is in, outermost first. */
export function foldersOf(node: HttpCollectionNode, nodesById: ReadonlyMap<string, HttpCollectionNode>): HttpCollectionNode[] {
  const folders: HttpCollectionNode[] = [];
  for (let folder = node.parentId ? nodesById.get(node.parentId) : undefined; folder; folder = folder.parentId ? nodesById.get(folder.parentId) : undefined) {
    folders.unshift(folder);
  }
  return folders;
}

/** The auth a request inherits: the nearest folder's that sets one, else the collection's. */
export function inheritedAuthOf(node: HttpCollectionNode, collection: HttpCollection, nodesById: ReadonlyMap<string, HttpCollectionNode>): InheritedAuthOf {
  const folder = [...foldersOf(node, nodesById)].reverse().find((item) => item.auth) ?? null;
  if (folder) return { auth: createAuth(folder.auth), folder, owner: `node-${folder.id}` };
  return { auth: collection.auth ? createAuth(collection.auth) : null, folder: null, owner: `col-${collection.id}` };
}

/** Scripts run before a request: the collection's, its folders' (outermost first), then its own. */
export function preRequestScripts(
  node: HttpCollectionNode | undefined,
  collection: HttpCollection | undefined,
  nodesById: ReadonlyMap<string, HttpCollectionNode>,
  request: HttpRequestDraft,
): ScriptSource[] {
  const scripts: ScriptSource[] = [];
  if (node && collection) {
    if (collection.script.trim()) scripts.push({ source: `Collection "${collection.name}"`, code: collection.script });
    for (const folder of foldersOf(node, nodesById)) if (folder.script.trim()) scripts.push({ source: `Folder "${folder.name}"`, code: folder.script });
  }
  if (request.preRequestScript.trim()) scripts.push({ source: 'Request', code: request.preRequestScript });
  return scripts;
}
