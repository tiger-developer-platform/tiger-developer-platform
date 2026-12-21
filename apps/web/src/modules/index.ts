import type { WorkbenchModule } from '../core/workbench/types';
import { databaseModule } from './database';
import { httpModule } from './http';
import { loadModule } from './load';

/**
 * Tools of the studio, in the order the shell shows them (the first one opens
 * the default tab). A new tool adds its module here and a `use…Workbench` call
 * to `useModules` in App.tsx, in the same order.
 */
export const MODULES = [databaseModule, httpModule, loadModule] as unknown as WorkbenchModule[];
