import type { AddProjectPayload, Project, ProjectFile, ProjectFileList, ProjectFileRef, ProjectFileStamp, ProjectFolder, SavedProjectFile, SaveProjectFilePayload } from '@tiger-developer-platform/contracts';

import { jsonBody, request } from '../../core/api/client';

const ROOT = '/projects';

export const projectsApi = {
  list: () => request<Project[]>(ROOT),
  add: (payload: AddProjectPayload) => request<Project>(ROOT, { method: 'POST', ...jsonBody(payload) }),
  rename: (id: string, name: string) => request<Project>(`${ROOT}/${id}/name`, { method: 'PUT', ...jsonBody({ name }) }),
  move: (id: string, collectionId: string | null) => request<Project>(`${ROOT}/${id}/collection`, { method: 'PUT', ...jsonBody({ collectionId }) }),
  trust: (id: string, trusted: boolean) => request<Project>(`${ROOT}/${id}/trust`, { method: 'PUT', ...jsonBody({ trusted }) }),
  /** Takes it from the list; the folder stays. */
  remove: (id: string) => request<void>(`${ROOT}/${id}`, { method: 'DELETE' }),
  files: (id: string) => request<ProjectFileList>(`${ROOT}/${id}/files`),
  folders: (id: string, paths: string[]) => request<ProjectFolder[]>(`${ROOT}/${id}/folders`, { method: 'POST', ...jsonBody({ paths }) }),
  create: (id: string, path: string, folder: boolean) => request<void>(`${ROOT}/${id}/entries`, { method: 'POST', ...jsonBody({ path, folder }) }),
  moveEntry: (id: string, from: string, to: string) => request<void>(`${ROOT}/${id}/entries`, { method: 'PUT', ...jsonBody({ from, to }) }),
  /** For good. */
  deleteEntry: (id: string, path: string) => request<void>(`${ROOT}/${id}/entries/delete`, { method: 'POST', ...jsonBody({ path }) }),
  read: (id: string, path: string) => request<ProjectFile>(`${ROOT}/${id}/file`, { method: 'POST', ...jsonBody({ path }) }),
  save: (id: string, payload: SaveProjectFilePayload) => request<SavedProjectFile>(`${ROOT}/${id}/file`, { method: 'PUT', ...jsonBody(payload) }),
  stamps: (files: ProjectFileRef[]) => request<ProjectFileStamp[]>(`${ROOT}/stamps`, { method: 'POST', ...jsonBody({ files }) }),
};
