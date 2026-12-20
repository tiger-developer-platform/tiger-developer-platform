import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { AppController } from './app.controller';
import { AppService } from './app.service';
import { SessionTokenGuard } from './core/auth/session-token.guard';
import { CoreModule } from './core/core.module';
import { FEATURE_MODULES } from './modules';

@Module({
  imports: [CoreModule, ...FEATURE_MODULES],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: SessionTokenGuard,
    },
  ],
})
export class AppModule {}
