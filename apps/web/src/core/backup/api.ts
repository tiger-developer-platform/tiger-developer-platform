import type { BackupStatus, CreateBackupPayload, OpenedBackup } from '@tiger-developer-platform/contracts';

import { jsonBody, request, requestBlob } from '../api/client';

export const backupApi = {
  status: () => request<BackupStatus>('/backup'),
  create: (payload: CreateBackupPayload) => requestBlob('/backup', { method: 'POST', ...jsonBody(payload) }),
  /** Reads a backup; its contents are null when it has a password. */
  open: (file: File) => request<OpenedBackup>('/backup/open', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }),
  unlock: (id: string, password: string) => request<OpenedBackup>(`/backup/open/${id}/unlock`, { method: 'POST', ...jsonBody({ password }) }),
  close: () => request<void>('/backup/open', { method: 'DELETE' }),
  /** Prepares the restore, made when the app starts again. */
  restore: (id: string, settings: Record<string, unknown>) => request<BackupStatus>(`/backup/open/${id}/restore`, { method: 'POST', ...jsonBody({ settings }) }),
  restorePrevious: (stamp: string, settings: Record<string, unknown>) => request<BackupStatus>('/backup/previous', { method: 'POST', ...jsonBody({ stamp, settings }) }),
  cancel: () => request<BackupStatus>('/backup/pending', { method: 'DELETE' }),
  clearResult: () => request<void>('/backup/result', { method: 'DELETE' }),
};
