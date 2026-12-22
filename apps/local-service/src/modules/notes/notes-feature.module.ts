import { Module } from '@nestjs/common';

import { NotesController } from './notes.controller';
import { NotesTransferService } from './notes-transfer.service';
import { NotesService } from './notes.service';

/** Notes: notebooks with sections of rich-text pages. */
@Module({
  controllers: [NotesController],
  providers: [NotesService, NotesTransferService],
})
export class NotesFeatureModule {}
