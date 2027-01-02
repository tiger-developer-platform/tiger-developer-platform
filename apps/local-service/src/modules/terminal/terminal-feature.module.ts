import { Module } from '@nestjs/common';

import { TerminalController } from './terminal.controller';
import { TerminalsService } from './terminals.service';

/** Shells of this computer in the panel at the bottom of the window. */
@Module({
  controllers: [TerminalController],
  providers: [TerminalsService],
  exports: [TerminalsService],
})
export class TerminalFeatureModule {}
