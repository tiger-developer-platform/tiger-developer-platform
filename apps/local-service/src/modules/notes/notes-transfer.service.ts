import { BadRequestException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NoteItemKind, NotePage, NotesImportResult, NotesImportTarget } from '@tiger-developer-platform/contracts';

import { StorageService } from '../../core/storage/storage.service';
import { assetIds } from './note-content';
import { decodeNotesFile, encodeNotesFile, MAX_FILE_BYTES, type FilePage, type FileSection, type NotesFile } from './notes-file';
import { NotesService } from './notes.service';

const IMPORTED = 'Imported';

/** `name`, or "name (2)" and so on when it is taken. */
function freeName(name: string, taken: string[]): string {
  let free = name;
  for (let count = 2; taken.includes(free); count += 1) free = `${name} (${count})`;
  return free;
}

/** Writes notes to the app's own file and adds the notes of such a file. */
@Injectable()
export class NotesTransferService {
  constructor(
    private readonly notes: NotesService,
    private readonly storage: StorageService,
  ) {}

  /** Everything, or one notebook, section or page (with its subpages); without the trash and earlier versions. */
  async export(item?: { kind: NoteItemKind; id: string }): Promise<Buffer> {
    return encodeNotesFile(this.collect(item));
  }

  private collect(item?: { kind: NoteItemKind; id: string }): NotesFile {
    const tree = this.notes.tree();
    const file: NotesFile = { notebooks: [], sections: [], pages: [], assets: {} };
    let size = 0;

    const addAssets = (json: string) => {
      size += json.length;
      for (const id of assetIds(json)) {
        if (file.assets[id]) continue;
        const row = this.storage.getDatabase().prepare('SELECT mime, data FROM note_assets WHERE id = ?').get(id) as { mime: string; data: Buffer } | undefined;
        if (!row) continue;
        file.assets[id] = { mime: row.mime, data: row.data.toString('base64') };
        size += file.assets[id].data.length;
      }
      if (size > MAX_FILE_BYTES) throw new BadRequestException('These notes are too large for one file. Export the notebooks or sections one by one.');
    };

    /** The pages and what is under them, each after the page it is under. */
    const pagesOf = (roots: NotePage[]): FilePage[] => {
      const pages: FilePage[] = [];
      const add = (page: NotePage, parent: number | null) => {
        const { title, favorite, createdAt, updatedAt, content } = this.notes.page(page.id);
        addAssets(JSON.stringify(content));
        const index = pages.push({ title, parent, favorite, createdAt, updatedAt, content }) - 1;
        for (const child of tree.pages) if (child.parentId === page.id) add(child, index);
      };
      for (const root of roots) add(root, null);
      return pages;
    };
    const sectionOf = ({ id, name, color }: { id: string } & Pick<FileSection, 'name' | 'color'>): FileSection => ({
      name,
      color,
      pages: pagesOf(tree.pages.filter((page) => page.sectionId === id && !page.parentId)),
    });

    if (item?.kind === 'page') file.pages = pagesOf([this.notes.page(item.id)]);
    else if (item?.kind === 'section') file.sections = tree.sections.filter((section) => section.id === item.id).map(sectionOf);
    else {
      file.notebooks = tree.notebooks
        .filter((notebook) => !item || notebook.id === item.id)
        .map(({ id, name, color }) => ({ name, color, sections: tree.sections.filter((section) => section.notebookId === id).map(sectionOf) }));
    }
    if (!file.notebooks.length && !file.sections.length && !file.pages.length) throw new BadRequestException('There is nothing to export.');
    return file;
  }

  /**
   * Adds the notes of a file; what is already there is never changed. Whole
   * notebooks come in as new ones. A section goes to the target's notebook and
   * a page to the target's section, or to an "Imported" one when there is none.
   */
  async import(data: Buffer, target: NotesImportTarget): Promise<NotesImportResult> {
    const file = await decodeNotesFile(data);
    if (!file.notebooks.length && !file.sections.length && !file.pages.length) throw new BadRequestException('The file has no notes.');
    return this.storage.getDatabase().transaction(() => this.add(file, target))();
  }

  private add(file: NotesFile, target: NotesImportTarget): NotesImportResult {
    const result: NotesImportResult = { notebooks: 0, sections: 0, pages: 0, missingImages: 0, firstPageId: null };
    /** New ids of the images, stored when a page first names them; null when the file lacks one. */
    const images = new Map<string, string | null>();
    const imageId = (id: string): string | null => {
      let created = images.get(id);
      if (created === undefined) {
        const asset = Object.hasOwn(file.assets, id) ? file.assets[id] : null;
        created = asset ? this.notes.createAsset(asset.mime, asset.data).id : null;
        if (!created) result.missingImages += 1;
        images.set(id, created);
      }
      return created;
    };

    const addPages = (sectionId: string, pages: FilePage[]) => {
      const ids: string[] = [];
      for (const { parent, content, ...page } of pages) {
        const json = JSON.stringify(content);
        // Always new ids: an id of the file must not lead to an image that is already here.
        const own = json.replace(/"assetId":"([0-9a-f-]{36})"/g, (_, id: string) => `"assetId":"${imageId(id) ?? randomUUID()}"`);
        const id = randomUUID();
        this.notes.insertPage({ ...page, id, sectionId, parentId: parent === null ? null : ids[parent], content: JSON.parse(own) as Record<string, unknown> });
        ids.push(id);
        result.firstPageId ??= id;
      }
      result.pages += pages.length;
    };
    const addSection = (notebookId: string, section: FileSection): string => {
      const taken = this.notes.tree().sections.filter((item) => item.notebookId === notebookId).map((item) => item.name);
      const { id } = this.notes.createSection(notebookId, freeName(section.name, taken), section.color);
      addPages(id, section.pages);
      result.sections += 1;
      return id;
    };
    const addNotebook = (name: string, color: FileSection['color']): string => {
      const taken = this.notes.tree().notebooks.map((item) => item.name);
      result.notebooks += 1;
      return this.notes.createNotebook(freeName(name, taken), color).id;
    };

    for (const notebook of file.notebooks) {
      const id = addNotebook(notebook.name, notebook.color);
      for (const section of notebook.sections) addSection(id, section);
    }
    if (!file.sections.length && !file.pages.length) return result;

    const { notebooks, sections } = this.notes.tree();
    let section = sections.find((item) => item.id === target.sectionId);
    let notebookId = notebooks.find((item) => item.id === (section?.notebookId ?? target.notebookId))?.id;
    notebookId ??= addNotebook(IMPORTED, 'gray');
    for (const item of file.sections) addSection(notebookId, item);
    if (file.pages.length) {
      section ??= sections.find((item) => item.notebookId === notebookId);
      if (section) addPages(section.id, file.pages);
      else addSection(notebookId, { name: IMPORTED, color: 'gray', pages: file.pages });
    }
    return result;
  }
}
