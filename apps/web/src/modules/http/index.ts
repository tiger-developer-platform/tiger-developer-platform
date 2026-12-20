import type { WorkbenchModule } from '../../core/workbench/types';
import HttpAbout from './HttpAbout';
import { httpSettingsSections } from './settings';
import { httpModuleTabKinds, type HttpModuleTab } from './tabs';
import { useHttpWorkbench } from './useHttpWorkbench';

/** HTTP client: request and WebSocket tabs, collections, environments and history. */
export const httpModule: WorkbenchModule<HttpModuleTab> = {
  id: 'http',
  label: 'HTTP Client',
  tabKinds: httpModuleTabKinds,
  settingsSections: httpSettingsSections,
  About: HttpAbout,
  useWorkbench: useHttpWorkbench,
};
