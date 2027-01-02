import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AddProjectPayload, Project, ProjectFile, ProjectFileList, ProjectFileRef, ProjectFileStamp, ProjectFolder, SavedProjectFile, SaveProjectFilePayload } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { ItemCollectionsService } from '../../core/item-collections/item-collections.service';
import { StorageService } from '../../core/storage/storage.service';
import { listFiles } from './file-list';
import { ProjectFiles } from './project-files';
import { projectKind } from './project-kind';

interface ProjectRow {
  id: string;
  name: string;
  path: string;
  collection_id: string | null;
  trusted: number;
}

const isFolder = (folder: string) => fs.stat(folder).then((info) => info.isDirectory(), () => false);

/** The folders the user has added, and the files in them. */
@Injectable()
export class ProjectsService {
  constructor(
    private readonly storage: StorageService,
    private readonly collections: ItemCollectionsService,
  ) {}

  private get db() {
    return this.storage.getDatabase();
  }

  list(): Promise<Project[]> {
    return Promise.all((this.db.prepare('SELECT * FROM projects ORDER BY name COLLATE NOCASE, id').all() as ProjectRow[]).map(toProject));
  }

  async add({ path: folder, name, collectionId }: AddProjectPayload): Promise<Project> {
    if (!path.isAbsolute(folder)) throw new BadRequestException('Enter the full path of the folder.');
    const root = path.resolve(folder);
    if (!(await isFolder(root))) throw new BadRequestException(`The folder ${root} was not found.`);
    const real = await fs.realpath(root);
    for (const row of this.db.prepare('SELECT * FROM projects').all() as ProjectRow[]) {
      if (row.path === root || (await fs.realpath(row.path).catch(() => null)) === real) throw new ConflictException(`This folder is in the list already, as "${row.name}".`);
    }
    const id = randomUUID();
    this.db.prepare('INSERT INTO projects (id, name, path, collection_id) VALUES (?, ?, ?, ?)').run(id, name?.trim() || path.basename(root) || root, root, this.collections.check('projects', collectionId));
    return toProject(this.row(id));
  }

  rename(id: string, name: string): Promise<Project> {
    this.row(id);
    this.db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(name.trim(), id);
    return toProject(this.row(id));
  }

  move(id: string, collectionId: string | null): Promise<Project> {
    this.row(id);
    this.db.prepare('UPDATE projects SET collection_id = ? WHERE id = ?').run(this.collections.check('projects', collectionId), id);
    return toProject(this.row(id));
  }

  trust(id: string, trusted: boolean): Promise<Project> {
    this.row(id);
    this.db.prepare('UPDATE projects SET trusted = ? WHERE id = ?').run(Number(trusted), id);
    return toProject(this.row(id));
  }

  isTrusted(id: string): boolean {
    return Boolean(this.row(id).trusted);
  }

  ids(): string[] {
    return (this.db.prepare('SELECT id FROM projects').all() as Array<{ id: string }>).map(({ id }) => id);
  }

  remove(id: string): void {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  files(id: string): Promise<ProjectFileList> {
    return listFiles(this.row(id).path);
  }

  folders(id: string, paths: string[]): Promise<ProjectFolder[]> {
    const files = this.open(id);
    return Promise.all(paths.map((folder) => files.list(folder)));
  }

  create(id: string, name: string, folder: boolean): Promise<void> {
    return this.open(id).create(name, folder);
  }

  moveEntry(id: string, from: string, to: string): Promise<void> {
    return this.open(id).move(from, to);
  }

  deleteEntry(id: string, name: string): Promise<void> {
    return this.open(id).delete(name);
  }

  read(id: string, name: string): Promise<ProjectFile> {
    return this.open(id).read(name);
  }

  save(id: string, payload: SaveProjectFilePayload): Promise<SavedProjectFile> {
    return this.open(id).save(payload);
  }

  stamps(files: ProjectFileRef[]): Promise<ProjectFileStamp[]> {
    const roots = new Map((this.db.prepare('SELECT * FROM projects').all() as ProjectRow[]).map((row) => [row.id, new ProjectFiles(row.path)]));
    return Promise.all(files.map(async ({ projectId, path: name }) => ({ projectId, path: name, stamp: (await roots.get(projectId)?.stamp(name)) ?? null })));
  }

  /** The folder of a project, which has to be there. */
  async folderOf(id: string): Promise<string> {
    const { path: root } = this.row(id);
    if (!(await isFolder(root))) throw new NotFoundException(`The folder ${root} was not found.`);
    return root;
  }

  private open(id: string): ProjectFiles {
    return new ProjectFiles(this.row(id).path);
  }

  private row(id: string): ProjectRow {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRow | undefined;
    if (!row) throw new NotFoundException('The project is not in the list anymore.');
    return row;
  }
}

async function toProject({ id, name, path: root, collection_id: collectionId, trusted }: ProjectRow): Promise<Project> {
  const missing = !(await isFolder(root));
  return { id, name, path: root, collectionId, kind: missing ? null : await projectKind(root), trusted: Boolean(trusted), missing };
}
