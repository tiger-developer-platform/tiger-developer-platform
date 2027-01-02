import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards, type CanActivate } from '@nestjs/common';
import type { Project, ProjectFile, ProjectFileList, ProjectFileStamp, ProjectFolder, SavedProjectFile } from '@tiger-developer-platform/contracts';

import { SESSION_TOKEN_ENV } from '../../core/auth/session-token.guard';
import { MoveToCollectionDto } from '../../core/item-collections/item-collections.dto';
import { AddProjectDto, CreateEntryDto, FoldersDto, MoveEntryDto, PathDto, RenameProjectDto, SaveFileDto, StampsDto } from './projects.dto';
import { ProjectsService } from './projects.service';

/** Without a token (only in development) any program could read and change the user's files. */
class TokenRequired implements CanActivate {
  canActivate(): boolean {
    if (!process.env[SESSION_TOKEN_ENV]) throw new ForbiddenException('Projects work only in the desktop app.');
    return true;
  }
}

@Controller('projects')
@UseGuards(TokenRequired)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  list(): Promise<Project[]> {
    return this.projects.list();
  }

  @Post()
  add(@Body() body: AddProjectDto): Promise<Project> {
    return this.projects.add(body);
  }

  /** Tells which open files have changed. */
  @Post('stamps')
  @HttpCode(200)
  stamps(@Body() body: StampsDto): Promise<ProjectFileStamp[]> {
    return this.projects.stamps(body.files);
  }

  @Put(':id/name')
  rename(@Param('id', ParseUUIDPipe) id: string, @Body() body: RenameProjectDto): Promise<Project> {
    return this.projects.rename(id, body.name);
  }

  @Put(':id/collection')
  move(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveToCollectionDto): Promise<Project> {
    return this.projects.move(id, body.collectionId);
  }

  /** Takes it from the list; the folder stays. */
  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string): void {
    this.projects.remove(id);
  }

  @Get(':id/files')
  files(@Param('id', ParseUUIDPipe) id: string): Promise<ProjectFileList> {
    return this.projects.files(id);
  }

  @Post(':id/folders')
  @HttpCode(200)
  folders(@Param('id', ParseUUIDPipe) id: string, @Body() body: FoldersDto): Promise<ProjectFolder[]> {
    return this.projects.folders(id, body.paths);
  }

  @Post(':id/entries')
  @HttpCode(204)
  create(@Param('id', ParseUUIDPipe) id: string, @Body() body: CreateEntryDto): Promise<void> {
    return this.projects.create(id, body.path, body.folder);
  }

  @Put(':id/entries')
  @HttpCode(204)
  moveEntry(@Param('id', ParseUUIDPipe) id: string, @Body() body: MoveEntryDto): Promise<void> {
    return this.projects.moveEntry(id, body.from, body.to);
  }

  /** For good; the app moves it to the trash instead where it can. */
  @Post(':id/entries/delete')
  @HttpCode(204)
  deleteEntry(@Param('id', ParseUUIDPipe) id: string, @Body() body: PathDto): Promise<void> {
    return this.projects.deleteEntry(id, body.path);
  }

  @Post(':id/file')
  @HttpCode(200)
  read(@Param('id', ParseUUIDPipe) id: string, @Body() body: PathDto): Promise<ProjectFile> {
    return this.projects.read(id, body.path);
  }

  @Put(':id/file')
  save(@Param('id', ParseUUIDPipe) id: string, @Body() body: SaveFileDto): Promise<SavedProjectFile> {
    return this.projects.save(id, body);
  }
}
