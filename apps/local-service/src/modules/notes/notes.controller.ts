import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Req, StreamableFile } from '@nestjs/common';
import type { Request } from 'express';
import type {
  Notebook,
  NoteAsset,
  NoteItemKind,
  NotePage,
  NotePageDetail,
  NoteSearchResult,
  NoteSection,
  NotesImportResult,
  NotesTree,
  NoteTask,
  NoteTrashItem,
  NoteVersion,
  NoteVersionDetail,
} from '@tiger-developer-platform/contracts';

import { readBody } from '../../core/http/read-body';
import { AddTaskDto, CheckTaskDto, CreateAssetDto, CreateNotebookDto, CreatePageDto, CreateSectionDto, MoveNotebookDto, MovePageDto, MoveSectionDto, SavePageDto, UpdateGroupDto } from './dto/notes.dto';
import { MAX_FILE_BYTES } from './notes-file';
import { NotesTransferService } from './notes-transfer.service';
import { NotesService } from './notes.service';

const KINDS: NoteItemKind[] = ['notebook', 'section', 'page'];

function itemKind(value: string): NoteItemKind {
  const kind = KINDS.find((item) => item === value);
  if (!kind) throw new BadRequestException('Unknown kind of item.');
  return kind;
}

@Controller('notes')
export class NotesController {
  constructor(
    private readonly notes: NotesService,
    private readonly transfer: NotesTransferService,
  ) {}

  @Get('tree')
  tree(): NotesTree {
    return this.notes.tree();
  }

  @Get('search')
  search(@Query('q') query?: string): NoteSearchResult[] {
    return this.notes.search(typeof query === 'string' ? query : '');
  }

  @Get('tasks')
  tasks(): NoteTask[] {
    return this.notes.tasks();
  }

  @Post('notebooks')
  createNotebook(@Body() body: CreateNotebookDto): Notebook {
    return this.notes.createNotebook(body.name, body.color);
  }

  @Patch('notebooks/:id')
  @HttpCode(204)
  updateNotebook(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateGroupDto): void {
    this.notes.updateGroup('notebook', id, body);
  }

  @Post('notebooks/:id/move')
  @HttpCode(204)
  moveNotebook(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveNotebookDto): void {
    this.notes.moveNotebook(id, body.beforeId);
  }

  @Post('sections')
  createSection(@Body() body: CreateSectionDto): NoteSection {
    return this.notes.createSection(body.notebookId, body.name, body.color);
  }

  @Patch('sections/:id')
  @HttpCode(204)
  updateSection(@Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateGroupDto): void {
    this.notes.updateGroup('section', id, body);
  }

  @Post('sections/:id/move')
  @HttpCode(204)
  moveSection(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveSectionDto): void {
    this.notes.moveSection(id, body.notebookId, body.beforeId);
  }

  @Post('pages')
  createPage(@Body() body: CreatePageDto): NotePageDetail {
    return this.notes.createPage(body);
  }

  @Get('pages/:id')
  page(@Param('id', ParseUUIDPipe) id: string): NotePageDetail {
    return this.notes.page(id);
  }

  @Put('pages/:id')
  savePage(@Param('id', ParseUUIDPipe) id: string, @Body() body: SavePageDto): NotePage {
    return this.notes.savePage(id, body);
  }

  @Post('pages/:id/move')
  @HttpCode(204)
  movePage(@Param('id', ParseUUIDPipe) id: string, @Body() body: MovePageDto): void {
    this.notes.movePage(id, body);
  }

  @Post('pages/:id/duplicate')
  duplicatePage(@Param('id', ParseUUIDPipe) id: string): NotePage {
    return this.notes.duplicatePage(id);
  }

  @Post('pages/:id/tasks')
  addTask(@Param('id', ParseUUIDPipe) id: string, @Body() body: AddTaskDto): NotePage {
    return this.notes.addTask(id, body.text);
  }

  @Post('pages/:id/tasks/check')
  checkTask(@Param('id', ParseUUIDPipe) id: string, @Body() body: CheckTaskDto): NotePage {
    return this.notes.checkTask(id, body, body.checked);
  }

  @Get('pages/:id/versions')
  versions(@Param('id', ParseUUIDPipe) id: string): NoteVersion[] {
    return this.notes.versions(id);
  }

  @Get('pages/:id/versions/:version')
  version(@Param('id', ParseUUIDPipe) id: string, @Param('version', ParseIntPipe) version: number): NoteVersionDetail {
    return this.notes.version(id, version);
  }

  @Get('trash')
  trashItems(): NoteTrashItem[] {
    return this.notes.trashItems();
  }

  @Post('trash/:kind/:id')
  @HttpCode(204)
  trash(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string): void {
    this.notes.trash(itemKind(kind), id);
  }

  @Post('trash/:kind/:id/restore')
  @HttpCode(204)
  restore(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string): void {
    this.notes.restore(itemKind(kind), id);
  }

  @Delete('trash/:kind/:id')
  @HttpCode(204)
  purge(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string): void {
    this.notes.purge(itemKind(kind), id);
  }

  @Delete('trash')
  @HttpCode(204)
  emptyTrash(): void {
    this.notes.emptyTrash();
  }

  // Export and import as the app's own file

  @Get('export')
  async exportAll(): Promise<StreamableFile> {
    return new StreamableFile(await this.transfer.export(), { type: 'application/octet-stream' });
  }

  @Get('export/:kind/:id')
  async exportItem(@Param('kind') kind: string, @Param('id', ParseUUIDPipe) id: string): Promise<StreamableFile> {
    return new StreamableFile(await this.transfer.export({ kind: itemKind(kind), id }), { type: 'application/octet-stream' });
  }

  /** The body is the file's raw bytes (application/octet-stream). */
  @Post('import')
  async import(@Req() request: Request, @Query('notebookId') notebookId?: string, @Query('sectionId') sectionId?: string): Promise<NotesImportResult> {
    return this.transfer.import(await readBody(request, MAX_FILE_BYTES), { notebookId, sectionId });
  }

  @Post('assets')
  createAsset(@Body() body: CreateAssetDto): NoteAsset {
    return this.notes.createAsset(body.mime, body.data);
  }

  @Get('assets/:id')
  asset(@Param('id', ParseUUIDPipe) id: string): StreamableFile {
    const { mime, data } = this.notes.asset(id);
    return new StreamableFile(data, { type: mime, length: data.length });
  }
}
