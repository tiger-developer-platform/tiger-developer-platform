import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res, StreamableFile } from '@nestjs/common';
import type { BackupStatus, OpenedBackup } from '@tiger-developer-platform/contracts';
import type { Request, Response } from 'express';
import * as fs from 'node:fs';

import { CreateBackupDto, RestoreBackupDto, RestorePreviousDto, UnlockBackupDto } from './backup.dto';
import { BackupService } from './backup.service';

/** One-file backups of the app's data. */
@Controller('backup')
export class BackupController {
  constructor(private readonly backups: BackupService) {}

  @Get()
  status(): BackupStatus {
    return this.backups.status();
  }

  @Post()
  @HttpCode(200)
  async create(@Body() payload: CreateBackupDto, @Res({ passthrough: true }) response: Response): Promise<StreamableFile> {
    const { file, directory } = await this.backups.create(payload);
    // Sent or not, the file is not kept.
    response.on('close', () => fs.rmSync(directory, { recursive: true, force: true }));
    return new StreamableFile(fs.createReadStream(file), { type: 'application/octet-stream', length: fs.statSync(file).size });
  }

  /** The body is the file's raw bytes (application/octet-stream). */
  @Post('open')
  open(@Req() request: Request): Promise<OpenedBackup> {
    return this.backups.open(request);
  }

  @Post('open/:id/unlock')
  unlock(@Param('id', ParseUUIDPipe) id: string, @Body() { password }: UnlockBackupDto): Promise<OpenedBackup> {
    return this.backups.unlock(id, password);
  }

  @Post('open/:id/restore')
  restore(@Param('id', ParseUUIDPipe) id: string, @Body() { settings }: RestoreBackupDto): BackupStatus {
    return this.backups.restore(id, settings);
  }

  @Delete('open')
  @HttpCode(204)
  close(): void {
    this.backups.close();
  }

  @Post('previous')
  previous(@Body() { stamp, settings }: RestorePreviousDto): BackupStatus {
    return this.backups.restorePrevious(stamp, settings);
  }

  @Delete('pending')
  cancel(): BackupStatus {
    return this.backups.cancel();
  }

  @Delete('result')
  @HttpCode(204)
  clearResult(): void {
    this.backups.clearResult();
  }
}
