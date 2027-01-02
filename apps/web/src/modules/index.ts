import type { WorkbenchModule } from '../core/workbench/types';
import { chatModule } from './chat';
import { databaseModule } from './database';
import { httpModule } from './http';
import { loadModule } from './load';
import { messagingModule } from './messaging';
import { migrationModule } from './migration';
import { notesModule } from './notes';
import { serversModule } from './servers';

/**
 * Tools of the studio, in the order the shell shows them (the first one opens
 * the default tab). A new tool adds its module here and a `use…Workbench` call
 * to `useModules` in App.tsx, in the same order.
 */
export const MODULES = [databaseModule, migrationModule, httpModule, loadModule, messagingModule, serversModule, notesModule, chatModule] as unknown as WorkbenchModule[];
