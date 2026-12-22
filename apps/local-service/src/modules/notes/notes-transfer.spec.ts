import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

import { StorageService } from '../../core/storage/storage.service';
import { FILE_FORMAT, FILE_VERSION } from './notes-file';
import { NotesTransferService } from './notes-transfer.service';
import { NotesService } from './notes.service';

const doc = (...content: unknown[]): Record<string, unknown> => ({ type: 'doc', content });
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const image = (assetId: string) => ({ type: 'noteImage', attrs: { assetId } });
const pack = (file: object) => gzipSync(JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, ...file }));

describe('Notes file', () => {
  let directory: string;
  let storage: StorageService;
  let notes: NotesService;
  let transfer: NotesTransferService;
  const originalDataDir = process.env.TIGER_DATA_DIR;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-notes-file-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    notes = new NotesService(storage);
    transfer = new NotesTransferService(notes, storage);
  });

  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  /** Work / Plans: "Plan" (favorite, with an image) > "Detail" > "Deep", then "Other". */
  function sample() {
    const notebook = notes.createNotebook('Work', 'red');
    const section = notes.createSection(notebook.id, 'Plans', 'teal');
    const plan = notes.createPage({ sectionId: section.id, title: 'Plan' });
    const detail = notes.createPage({ sectionId: section.id, parentId: plan.id, title: 'Detail' });
    notes.createPage({ sectionId: section.id, parentId: detail.id, title: 'Deep' });
    notes.createPage({ sectionId: section.id, title: 'Other' });
    const asset = notes.createAsset('image/png', Buffer.from('picture').toString('base64'));
    notes.savePage(plan.id, { content: doc(paragraph('Şifre yok'), image(asset.id), image(asset.id)), favorite: true });
    return { notebook, section, plan, asset };
  }
  /** The live notes as text, with the subpages indented. */
  const outline = () => {
    const { notebooks, sections, pages } = notes.tree();
    const pagesUnder = (sectionId: string, parentId: string | null, indent: string): string[] =>
      pages.filter((page) => page.sectionId === sectionId && page.parentId === parentId).flatMap((page) => [indent + page.title, ...pagesUnder(sectionId, page.id, `${indent} `)]);
    return notebooks.flatMap((notebook) => [
      `# ${notebook.name}`,
      ...sections.filter((section) => section.notebookId === notebook.id).flatMap((section) => [`## ${section.name}`, ...pagesUnder(section.id, null, '')]),
    ]);
  };

  it('brings everything back after it is gone', async () => {
    const { notebook, plan, asset } = sample();
    const before = outline();
    storage.getDatabase().prepare("UPDATE note_pages SET created_at = '2020-01-02T03:04:05.000Z' WHERE id = ?").run(plan.id);
    const file = await transfer.export();
    notes.trash('notebook', notebook.id);
    notes.emptyTrash();
    storage.getDatabase().prepare('DELETE FROM note_assets').run();

    const result = await transfer.import(file, {});
    expect(result).toMatchObject({ notebooks: 1, sections: 1, pages: 4, missingImages: 0 });
    expect(outline()).toEqual(before);
    expect(notes.tree()).toMatchObject({ notebooks: [{ color: 'red' }], sections: [{ color: 'teal' }] });

    const page = notes.page(result.firstPageId!);
    expect(page).toMatchObject({ title: 'Plan', favorite: true, createdAt: '2020-01-02T03:04:05.000Z' });
    const [text, first, second] = page.content.content as Array<{ attrs: { assetId: string } }>;
    expect(text).toEqual(paragraph('Şifre yok'));
    expect(first.attrs.assetId).toBe(second.attrs.assetId);
    expect(first.attrs.assetId).not.toBe(asset.id);
    expect(notes.asset(first.attrs.assetId)).toMatchObject({ mime: 'image/png', data: Buffer.from('picture') });
    expect(notes.search('sifre')).toHaveLength(1);
  });

  it('adds copies next to what is there', async () => {
    const { plan } = sample();
    await transfer.import(await transfer.export(), {});
    expect(notes.tree().notebooks.map((notebook) => notebook.name)).toEqual(['Work', 'Work (2)']);
    expect(notes.page(plan.id).title).toBe('Plan');
  });

  it('leaves the trash out', async () => {
    const { plan } = sample();
    notes.trash('page', plan.id);
    const { notebooks } = JSON.parse(gunzipSync(await transfer.export()).toString()) as { notebooks: Array<{ sections: Array<{ pages: Array<{ title: string }> }> }> };
    expect(notebooks[0].sections[0].pages.map((page) => page.title)).toEqual(['Other']);
    await expect(transfer.export({ kind: 'page', id: plan.id })).rejects.toThrow('not found');
  });

  it('puts a section and a page where they are asked to go', async () => {
    const { section, plan } = sample();
    const sectionFile = await transfer.export({ kind: 'section', id: section.id });
    const pageFile = await transfer.export({ kind: 'page', id: plan.id });
    const other = notes.createNotebook('Home', 'blue');

    await transfer.import(sectionFile, { notebookId: other.id });
    const target = notes.tree().sections.find((item) => item.notebookId === other.id)!;
    expect(await transfer.import(pageFile, { sectionId: target.id })).toMatchObject({ notebooks: 0, sections: 0, pages: 3 });
    // The section's own notebook already has one with that name.
    await transfer.import(sectionFile, { sectionId: section.id });
    const plans = ['Plan', ' Detail', '  Deep', 'Other'];
    expect(outline()).toEqual(['# Work', '## Plans', ...plans, '## Plans (2)', ...plans, '# Home', '## Plans', ...plans, 'Plan', ' Detail', '  Deep']);
  });

  it('makes a place for a page when there is none', async () => {
    const { plan, notebook } = sample();
    const file = await transfer.export({ kind: 'page', id: plan.id });
    notes.trash('notebook', notebook.id);
    await transfer.import(file, {});
    expect(outline()).toEqual(['# Imported', '## Imported', 'Plan', ' Detail', '  Deep']);
  });

  it('never leads to an image that is not from the file', async () => {
    const own = notes.createAsset('image/png', Buffer.from('mine').toString('base64'));
    const other = '00000000-0000-4000-8000-000000000001';
    const page = (id: string) => ({ title: 'Page', content: doc(image(id)) });
    const file = pack({ pages: [page(own.id), page(other)], assets: { [other]: { mime: 'image/svg+xml', data: 'PHN2Zz4=' } } });
    const result = await transfer.import(file, {});
    expect(result.missingImages).toBe(2);
    expect(JSON.stringify(notes.page(result.firstPageId!).content)).not.toContain(own.id);
  });

  it('refuses other files and adds nothing from a damaged one', async () => {
    const page = { title: 'Page', content: doc() };
    await expect(transfer.import(Buffer.from('hello'), {})).rejects.toThrow('not a notes file');
    await expect(transfer.import(gzipSync('{"format":"other"}'), {})).rejects.toThrow('not a notes file');
    await expect(transfer.import(pack({ version: FILE_VERSION + 1 }), {})).rejects.toThrow('newer version');
    await expect(transfer.import(pack({}), {})).rejects.toThrow('no notes');
    await expect(transfer.import(pack({ pages: [page, { ...page, parent: 1 }] }), {})).rejects.toThrow('damaged');
    await expect(transfer.import(pack({ pages: [{ title: 'No content' }] }), {})).rejects.toThrow('damaged');
    expect(outline()).toEqual([]);
  });
});
