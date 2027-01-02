import { Module } from '@nestjs/common';
import * as path from 'node:path';

import { StorageService } from '../../core/storage/storage.service';
import { ProjectsFeatureModule } from '../projects/projects-feature.module';
import { JavaToolchains } from '../run/java/jdks';
import { RunFeatureModule } from '../run/run-feature.module';
import { javaLanguageRecipe } from './java.recipe';
import { LANGUAGE_RECIPES } from './language-recipe';
import { LanguageController } from './language.controller';
import { LanguageService } from './language.service';
import { typescriptRecipe } from './typescript.recipe';

/** Language servers for the editor: completion, errors and definitions. A new language is a recipe that is added here. */
@Module({
  imports: [ProjectsFeatureModule, RunFeatureModule],
  controllers: [LanguageController],
  providers: [
    {
      provide: LANGUAGE_RECIPES,
      inject: [StorageService, JavaToolchains],
      useFactory: (storage: StorageService, toolchains: JavaToolchains) => [typescriptRecipe(), javaLanguageRecipe({ workspaces: () => path.join(storage.getDataDirectory(), 'language', 'java'), toolchains: () => toolchains.list() })],
    },
    LanguageService,
  ],
})
export class LanguageFeatureModule {}
