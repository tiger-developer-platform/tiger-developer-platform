import { Inject, Module, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import * as path from 'node:path';

import { CredentialModule } from '../../core/credentials/credential.module';
import { SoftwareStore } from '../../core/software/software-store';
import { StorageService } from '../../core/storage/storage.service';
import { HttpFeatureModule } from '../http/http-feature.module';
import { HttpProxyService } from '../http/proxy/http-proxy.service';
import { ProjectsFeatureModule } from '../projects/projects-feature.module';
import { TerminalFeatureModule } from '../terminal/terminal-feature.module';
import { javaRecipe } from './java/java.recipe';
import { JavaToolchains } from './java/jdks';
import { RUN_RECIPES } from './run-recipe';
import { RunController } from './run.controller';
import { RunService } from './run.service';

/** What the app downloads to run programs with, such as JDKs. */
const TOOLCHAIN_STORE = Symbol('TOOLCHAIN_STORE');

/**
 * Runs the programs of projects, in the terminal panel. A new language is a recipe that is
 * added here. Downloads go through the HTTP client's proxy and trusted CAs.
 */
@Module({
  imports: [CredentialModule, HttpFeatureModule, ProjectsFeatureModule, TerminalFeatureModule],
  controllers: [RunController],
  providers: [
    { provide: TOOLCHAIN_STORE, inject: [StorageService, HttpProxyService], useFactory: (storage: StorageService, proxy: HttpProxyService) => new SoftwareStore(() => path.join(storage.getDataDirectory(), 'toolchains'), () => proxy.dispatcher(false)) },
    { provide: JavaToolchains, inject: [TOOLCHAIN_STORE], useFactory: (store: SoftwareStore) => new JavaToolchains(store) },
    { provide: RUN_RECIPES, inject: [JavaToolchains], useFactory: (java: JavaToolchains) => [javaRecipe(java)] },
    RunService,
  ],
  exports: [JavaToolchains],
})
export class RunFeatureModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(TOOLCHAIN_STORE) private readonly store: SoftwareStore,
    private readonly java: JavaToolchains,
  ) {}

  onModuleInit(): void {
    this.store.cleanUp();
  }

  onModuleDestroy(): void {
    this.java.stop();
  }
}
