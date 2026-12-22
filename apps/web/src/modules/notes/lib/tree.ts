import type { NoteItemKind, NotePage, NotesTree } from '@tiger-developer-platform/contracts';

/** Where an item is moved: before `beforeId`, or last when it is null. */
export type NoteMove =
  | { kind: 'notebook'; id: string; beforeId: string | null }
  | { kind: 'section'; id: string; notebookId: string; beforeId: string | null }
  | { kind: 'page'; id: string; sectionId: string; parentId: string | null; beforeId: string | null };

export interface NoteRef {
  kind: NoteItemKind;
  id: string;
}

/** Part of a row under the pointer. */
export type DropZone = 'before' | 'into' | 'after';

export const UNTITLED = 'Untitled page';
export const pageTitle = (title: string) => title.trim() || UNTITLED;

export const subpagesOf = (pages: NotePage[], sectionId: string, parentId: string | null) =>
  pages.filter((page) => page.sectionId === sectionId && page.parentId === parentId);

/** The page and every page under it. */
export function subtreeIds(pages: NotePage[], id: string): Set<string> {
  const ids = new Set([id]);
  for (let added = true; added; ) {
    added = false;
    for (const page of pages) {
      if (page.parentId && ids.has(page.parentId) && !ids.has(page.id)) {
        ids.add(page.id);
        added = true;
      }
    }
  }
  return ids;
}

/** The item that follows `id` in the list, leaving out the dragged one (null: `id` is the last). */
function following(items: Array<{ id: string }>, id: string, dragged: string): string | null {
  const rest = items.filter((item) => item.id === id || item.id !== dragged);
  return rest[rest.findIndex((item) => item.id === id) + 1]?.id ?? null;
}

/** The move a drop on a row means; null when the item cannot go there. */
export function dropMove(tree: NotesTree, dragged: NoteRef, target: NoteRef, zone: DropZone): NoteMove | null {
  if (dragged.id === target.id) return null;

  if (dragged.kind === 'notebook') {
    if (target.kind !== 'notebook') return null;
    return { kind: 'notebook', id: dragged.id, beforeId: zone === 'before' ? target.id : following(tree.notebooks, target.id, dragged.id) };
  }

  if (dragged.kind === 'section') {
    if (target.kind === 'notebook') return { kind: 'section', id: dragged.id, notebookId: target.id, beforeId: null };
    const section = target.kind === 'section' ? tree.sections.find((item) => item.id === target.id) : undefined;
    if (!section) return null;
    const siblings = tree.sections.filter((item) => item.notebookId === section.notebookId);
    return {
      kind: 'section',
      id: dragged.id,
      notebookId: section.notebookId,
      beforeId: zone === 'before' ? section.id : following(siblings, section.id, dragged.id),
    };
  }

  if (target.kind === 'section') return { kind: 'page', id: dragged.id, sectionId: target.id, parentId: null, beforeId: null };
  const page = target.kind === 'page' ? tree.pages.find((item) => item.id === target.id) : undefined;
  // A page cannot go under itself.
  if (!page || subtreeIds(tree.pages, dragged.id).has(page.id)) return null;
  if (zone === 'into') return { kind: 'page', id: dragged.id, sectionId: page.sectionId, parentId: page.id, beforeId: null };
  return {
    kind: 'page',
    id: dragged.id,
    sectionId: page.sectionId,
    parentId: page.parentId,
    beforeId: zone === 'before' ? page.id : following(subpagesOf(tree.pages, page.sectionId, page.parentId), page.id, dragged.id),
  };
}

/** "Notebook › Section" of a page. */
export function pageLocation(tree: NotesTree | null, pageId: string) {
  const page = tree?.pages.find((item) => item.id === pageId) ?? null;
  const section = tree?.sections.find((item) => item.id === page?.sectionId) ?? null;
  const notebook = tree?.notebooks.find((item) => item.id === section?.notebookId) ?? null;
  return { page, section, notebook };
}
