import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';
import { documents, type Draft } from './lib/documents';

/** A file of a project. */
export interface ProjectFileTab extends BaseTab {
  kind: 'projects:file';
  projectId: string;
  /** In the project, with "/". */
  path: string;
  /** Opened with one click: the next file takes its place. */
  preview?: boolean;
  /** Changes that are not saved yet; they survive a restart. */
  draft?: Draft;
}

export const isFileTab = (tab: BaseTab): tab is ProjectFileTab => tab.kind === 'projects:file';

export const createFileTab = (projectId: string, path: string, preview: boolean): ProjectFileTab => ({ kind: 'projects:file', id: crypto.randomUUID(), projectId, path, preview: preview || undefined });

export const projectTabKinds: Array<TabKindDefinition<ProjectFileTab>> = [
  {
    kind: 'projects:file',
    // The document is newer than the draft in the tab, which follows it with a delay.
    serialize: (tab) => ({ ...tab, draft: documents.draftOf(tab.id, tab.draft) }),
    revive: (stored) => (typeof stored.projectId === 'string' && typeof stored.path === 'string' ? (stored as unknown as ProjectFileTab) : null),
    detachBlocker: (tab) => (documents.hasUnstoredChanges(tab.id) ? 'Save the file first. Its changes are too large to move to another window.' : null),
  },
];
