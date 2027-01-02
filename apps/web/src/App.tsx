import type { ModuleWorkbench, ShellApi } from './core/workbench/types';
import Workbench from './core/workbench/Workbench';
import { MODULES } from './modules';
import { chatModule } from './modules/chat';
import type { ChatTab } from './modules/chat/tabs';
import { databaseModule } from './modules/database';
import type { WorkspaceTab } from './modules/database/tabs';
import { httpModule } from './modules/http';
import type { HttpModuleTab } from './modules/http/tabs';
import { loadModule } from './modules/load';
import type { LoadPlanTab } from './modules/load/tabs';
import { messagingModule } from './modules/messaging';
import type { MessagingTab } from './modules/messaging/tabs';
import { migrationModule } from './modules/migration';
import type { MigrationModuleTab } from './modules/migration/tabs';
import { notesModule } from './modules/notes';
import type { NotePageTab } from './modules/notes/tabs';
import { projectsModule } from './modules/projects';
import type { ProjectFileTab } from './modules/projects/tabs';
import { serversModule } from './modules/servers';
import type { ServersTab } from './modules/servers/tabs';
import { terminalPanel } from './modules/terminal';

/**
 * Each module's workbench hook, always called in the same order as MODULES.
 * The shell's tab store holds the tabs of every module; each module acts only
 * on its own kinds.
 */
function useModules(shell: ShellApi): ModuleWorkbench[] {
  const projects = projectsModule.useWorkbench(shell as unknown as ShellApi<ProjectFileTab>);
  const database = databaseModule.useWorkbench(shell as unknown as ShellApi<WorkspaceTab>);
  const migration = migrationModule.useWorkbench(shell as unknown as ShellApi<MigrationModuleTab>);
  const http = httpModule.useWorkbench(shell as unknown as ShellApi<HttpModuleTab>);
  const load = loadModule.useWorkbench(shell as unknown as ShellApi<LoadPlanTab>);
  const messaging = messagingModule.useWorkbench(shell as unknown as ShellApi<MessagingTab>);
  const servers = serversModule.useWorkbench(shell as unknown as ShellApi<ServersTab>);
  const notes = notesModule.useWorkbench(shell as unknown as ShellApi<NotePageTab>);
  const chat = chatModule.useWorkbench(shell as unknown as ShellApi<ChatTab>);
  return [projects, database, migration, http, load, messaging, servers, notes, chat] as unknown as ModuleWorkbench[];
}

function App() {
  return <Workbench modules={MODULES} useModules={useModules} panel={terminalPanel} />;
}

export default App;
