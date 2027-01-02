import { AiFeatureModule } from './ai/ai-feature.module';
import { DatabaseFeatureModule } from './database/database-feature.module';
import { HttpFeatureModule } from './http/http-feature.module';
import { LanguageFeatureModule } from './language/language-feature.module';
import { LoadFeatureModule } from './load/load-feature.module';
import { MessagingFeatureModule } from './messaging/messaging-feature.module';
import { MigrationFeatureModule } from './migration/migration-feature.module';
import { NotesFeatureModule } from './notes/notes-feature.module';
import { ProjectsFeatureModule } from './projects/projects-feature.module';
import { RunFeatureModule } from './run/run-feature.module';
import { ServersFeatureModule } from './servers/servers-feature.module';
import { TerminalFeatureModule } from './terminal/terminal-feature.module';

/**
 * Feature modules loaded by the service. A new tool adds its Nest module
 * here; it may use `src/core` but not another feature's files.
 */
export const FEATURE_MODULES = [DatabaseFeatureModule, HttpFeatureModule, LanguageFeatureModule, LoadFeatureModule, MessagingFeatureModule, MigrationFeatureModule, NotesFeatureModule, ProjectsFeatureModule, RunFeatureModule, ServersFeatureModule, TerminalFeatureModule, AiFeatureModule];
