import type { WorkbenchModule } from '../../core/workbench/types';
import { noteTabKinds, type NotePageTab } from './tabs';
import { useNotesWorkbench } from './useNotesWorkbench';

/** Notes: notebooks with sections of rich-text pages, kept by the local service. */
export const notesModule: WorkbenchModule<NotePageTab> = {
  id: 'notes',
  label: 'Notes',
  tabKinds: noteTabKinds,
  useWorkbench: useNotesWorkbench,
};
