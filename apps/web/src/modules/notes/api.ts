import type {
  CreateNotePagePayload,
  Notebook,
  NoteAsset,
  NoteColor,
  NoteItemKind,
  NotePage,
  NotePageDetail,
  NoteSearchResult,
  NoteSection,
  NotesImportResult,
  NotesImportTarget,
  NotesTree,
  NoteTask,
  NoteTrashItem,
  NoteVersion,
  NoteVersionDetail,
  SaveNotePagePayload,
} from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestBlob } from '../../core/api/client';
import type { NoteMove } from './lib/tree';

const post = (payload?: unknown): RequestInit => ({ method: 'POST', ...(payload === undefined ? {} : jsonBody(payload)) });

export const notesApi = {
  tree: () => request<NotesTree>('/notes/tree'),
  search: (query: string) => request<NoteSearchResult[]>(`/notes/search?${new URLSearchParams({ q: query })}`),
  tasks: () => request<NoteTask[]>('/notes/tasks'),
  addTask: (pageId: string, text: string) => request<NotePage>(`/notes/pages/${pageId}/tasks`, post({ text })),
  checkTask: ({ pageId, index, text }: NoteTask, checked: boolean) => request<NotePage>(`/notes/pages/${pageId}/tasks/check`, post({ index, text, checked })),

  createNotebook: (name: string, color: NoteColor) => request<Notebook>('/notes/notebooks', post({ name, color })),
  createSection: (notebookId: string, name: string, color: NoteColor) => request<NoteSection>('/notes/sections', post({ notebookId, name, color })),
  updateGroup: (kind: 'notebook' | 'section', id: string, patch: { name?: string; color?: NoteColor }) =>
    request<void>(`/notes/${kind}s/${id}`, { method: 'PATCH', ...jsonBody(patch) }),
  move: ({ kind, id, ...target }: NoteMove) => request<void>(`/notes/${kind}s/${id}/move`, post(target)),

  createPage: (payload: CreateNotePagePayload) => request<NotePageDetail>('/notes/pages', post(payload)),
  page: (id: string) => request<NotePageDetail>(`/notes/pages/${id}`),
  savePage: (id: string, payload: SaveNotePagePayload) => request<NotePage>(`/notes/pages/${id}`, { method: 'PUT', ...jsonBody(payload) }),
  duplicatePage: (id: string) => request<NotePage>(`/notes/pages/${id}/duplicate`, post()),
  versions: (id: string) => request<NoteVersion[]>(`/notes/pages/${id}/versions`),
  version: (id: string, version: number) => request<NoteVersionDetail>(`/notes/pages/${id}/versions/${version}`),

  trashItems: () => request<NoteTrashItem[]>('/notes/trash'),
  trash: (kind: NoteItemKind, id: string) => request<void>(`/notes/trash/${kind}/${id}`, post()),
  restore: (kind: NoteItemKind, id: string) => request<void>(`/notes/trash/${kind}/${id}/restore`, post()),
  purge: (kind: NoteItemKind, id: string) => request<void>(`/notes/trash/${kind}/${id}`, { method: 'DELETE' }),
  emptyTrash: () => request<void>('/notes/trash', { method: 'DELETE' }),

  exportFile: (item?: { kind: NoteItemKind; id: string }) => requestBlob(item ? `/notes/export/${item.kind}/${item.id}` : '/notes/export'),
  importFile: (file: Blob, target: NotesImportTarget) =>
    request<NotesImportResult>(`/notes/import?${new URLSearchParams({ ...target })}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } }),

  createAsset: (mime: string, data: string) => request<NoteAsset>('/notes/assets', post({ mime, data })),
  asset: (id: string) => requestBlob(`/notes/assets/${id}`),
};
