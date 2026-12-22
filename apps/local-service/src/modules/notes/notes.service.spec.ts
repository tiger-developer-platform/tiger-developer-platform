import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { StorageService } from '../../core/storage/storage.service';
import { foldText, readContent, snippetOf } from './note-content';
import { KEPT_VERSIONS, NotesService, TRASH_DAYS } from './notes.service';

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content: unknown[]): Record<string, unknown> => ({ type: 'doc', content });
const task = (text: string, checked: boolean, ...nested: unknown[]) => ({ type: 'taskItem', attrs: { checked }, content: [paragraph(text), ...nested] });

describe('Notes', () => {
  let directory: string;
  let storage: StorageService;
  let notes: NotesService;
  const originalDataDir = process.env.TIGER_DATA_DIR;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-notes-'));
    process.env.TIGER_DATA_DIR = directory;
    storage = new StorageService();
    storage.onModuleInit();
    notes = new NotesService(storage);
  });

  afterEach(() => {
    storage.onModuleDestroy();
    process.env.TIGER_DATA_DIR = originalDataDir;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const section = (name = 'Section') => notes.createSection(notes.createNotebook(`${name} book`, 'blue').id, name, 'green');
  const titles = () => notes.tree().pages.map((page) => page.title);

  it('reads text and tasks, nested ones too', () => {
    const info = readContent(doc(paragraph('Hello'), { type: 'taskList', content: [task('Outer', false, { type: 'taskList', content: [task('Inner', true)] })] }));
    expect(info).toEqual({ text: 'Hello\nOuter\nInner', openTasks: [{ index: 0, text: 'Outer' }], doneTasks: 1 });
  });

  it('folds case and accents without moving characters', () => {
    expect(foldText('İSTANBUL ışık Çağrı')).toBe('istanbul isik cagri');
    expect(snippetOf(`${'x'.repeat(100)} Şifre burada`, ['sifre'])).toMatch(/^…x+ Şifre burada$/);
    expect(snippetOf('nothing', ['sifre'])).toBe('');
  });

  it('saves a page and refuses a save that started from an older revision', () => {
    const page = notes.createPage({ sectionId: section().id, title: 'Plan' });
    const saved = notes.savePage(page.id, { content: doc(paragraph('One')), revision: page.revision });
    expect(saved.revision).toBe(page.revision + 1);
    expect(() => notes.savePage(page.id, { content: doc(paragraph('Two')), revision: page.revision })).toThrow('another window');
    // Without a revision it overwrites, and keeps what was there.
    notes.savePage(page.id, { content: doc(paragraph('Three')) });
    expect(notes.page(page.id).content).toEqual(doc(paragraph('Three')));
    const [version] = notes.versions(page.id);
    expect(notes.version(page.id, version.id).content).toEqual(doc(paragraph('One')));
    // A new title alone is not a change of the content.
    expect(notes.savePage(page.id, { title: 'Renamed' }).revision).toBe(saved.revision + 1);
  });

  it('keeps versions at intervals while editing, and only the latest ones', () => {
    const page = notes.createPage({ sectionId: section().id });
    let { revision } = page;
    for (let index = 0; index < 5; index += 1) ({ revision } = notes.savePage(page.id, { content: doc(paragraph(`Edit ${index}`)), revision }));
    expect(notes.versions(page.id)).toHaveLength(1);
    for (let index = 0; index < KEPT_VERSIONS + 5; index += 1) notes.savePage(page.id, { content: doc(paragraph(`Overwrite ${index}`)) });
    expect(notes.versions(page.id)).toHaveLength(KEPT_VERSIONS);
  });

  it('orders and moves pages with their subpages', () => {
    const first = section('First');
    const second = section('Second');
    const a = notes.createPage({ sectionId: first.id, title: 'A' });
    const b = notes.createPage({ sectionId: first.id, title: 'B' });
    const child = notes.createPage({ sectionId: first.id, parentId: a.id, title: 'A1' });
    notes.movePage(b.id, { sectionId: first.id, parentId: null, beforeId: a.id });
    expect(notes.tree().pages.filter((page) => !page.parentId).map((page) => page.title)).toEqual(['B', 'A']);

    expect(() => notes.movePage(a.id, { sectionId: first.id, parentId: child.id, beforeId: null })).toThrow('under itself');
    notes.movePage(a.id, { sectionId: second.id, parentId: null, beforeId: null });
    expect(notes.page(child.id)).toMatchObject({ sectionId: second.id, parentId: a.id });

    const copy = notes.duplicatePage(b.id);
    expect(copy).toMatchObject({ title: 'B copy', sectionId: first.id });
  });

  it('searches titles and text, title matches first', () => {
    const { id } = section();
    const text = notes.createPage({ sectionId: id, title: 'Notes' });
    notes.savePage(text.id, { content: doc(paragraph('The İstanbul server is down')) });
    notes.createPage({ sectionId: id, title: 'istanbul' });
    const results = notes.search('ISTANBUL');
    expect(results.map((result) => result.title)).toEqual(['istanbul', 'Notes']);
    expect(results[1].snippet).toContain('İstanbul');
    expect(notes.search('istanbul down')).toHaveLength(1);
    expect(notes.search('100%')).toEqual([]);
    expect(notes.search('  ')).toEqual([]);
  });

  it('lists the unchecked tasks of live pages', () => {
    const { id } = section();
    const page = notes.createPage({ sectionId: id, title: 'Todo' });
    notes.savePage(page.id, { content: doc({ type: 'taskList', content: [task('Ship it', false), task('Done', true)] }) });
    expect(notes.tasks()).toEqual([{ pageId: page.id, pageTitle: 'Todo', index: 0, text: 'Ship it' }]);
    expect(notes.tree().pages[0]).toMatchObject({ openTasks: 1, doneTasks: 1 });
    notes.trash('section', id);
    expect(notes.tasks()).toEqual([]);
  });

  it('adds tasks at the end of a page', () => {
    const page = notes.createPage({ sectionId: section().id, title: 'Tasks' });
    notes.addTask(page.id, ' One ');
    notes.addTask(page.id, 'Two');
    expect(notes.page(page.id).content).toEqual(doc({ type: 'taskList', content: [task('One', false), task('Two', false)] }, { type: 'paragraph' }));
    notes.savePage(page.id, { content: doc(paragraph('Text')) });
    notes.addTask(page.id, 'Three');
    expect(notes.page(page.id).content).toEqual(doc(paragraph('Text'), { type: 'taskList', content: [task('Three', false)] }));
  });

  it('checks and unchecks a task of the list, unless it changed meanwhile', () => {
    const page = notes.createPage({ sectionId: section().id, title: 'Todo' });
    const list = (inner: boolean) => doc({ type: 'taskList', content: [task('Done', true), task('Outer', false, { type: 'taskList', content: [task('Same', inner)] }), task('Same', false)] });
    notes.savePage(page.id, { content: list(false) });
    const inner = notes.tasks()[1];
    expect(inner).toMatchObject({ index: 2, text: 'Same' });
    notes.checkTask(page.id, inner, true);
    expect(notes.page(page.id).content).toEqual(list(true));
    expect(notes.tasks().map((item) => item.index)).toEqual([1, 3]);
    notes.checkTask(page.id, inner, false);
    expect(notes.page(page.id).content).toEqual(list(false));
    expect(() => notes.checkTask(page.id, { index: 1, text: 'Other' }, true)).toThrow('no longer there');
    expect(() => notes.checkTask(page.id, { index: 9, text: 'Same' }, true)).toThrow('no longer there');
  });

  it('hides what is in the trash and restores it with what it is in', () => {
    const { id, notebookId } = section();
    const page = notes.createPage({ sectionId: id, title: 'Page' });
    const child = notes.createPage({ sectionId: id, parentId: page.id, title: 'Child' });

    notes.trash('page', child.id);
    notes.trash('page', page.id);
    expect(titles()).toEqual([]);
    // Its page is still deleted: the subpage goes to the top.
    notes.restore('page', child.id);
    expect(notes.tree().pages).toMatchObject([{ title: 'Child', parentId: null }]);

    notes.trash('notebook', notebookId);
    expect(() => notes.page(child.id)).toThrow('not found');
    expect(notes.search('child')).toEqual([]);
    notes.restore('page', page.id);
    expect(titles().sort()).toEqual(['Child', 'Page']);

    expect(() => notes.purge('page', page.id)).toThrow('not in the trash');
    notes.trash('page', page.id);
    notes.emptyTrash();
    expect(titles()).toEqual(['Child']);
    expect(notes.trashItems()).toEqual([]);
  });

  it('cleans up old trash and images no page uses', () => {
    const { id } = section();
    const page = notes.createPage({ sectionId: id, title: 'Kept' });
    const old = notes.createPage({ sectionId: id, title: 'Old' });
    const data = Buffer.from('image').toString('base64');
    const used = notes.createAsset('image/png', data);
    const unused = notes.createAsset('image/png', data);
    notes.savePage(page.id, { content: doc({ type: 'noteImage', attrs: { assetId: used.id } }) });
    notes.trash('page', old.id);
    const past = new Date(Date.now() - (TRASH_DAYS + 1) * 86_400_000).toISOString();
    storage.getDatabase().prepare('UPDATE note_pages SET deleted_at = ? WHERE id = ?').run(past, old.id);
    const recent = notes.createAsset('image/png', data);
    storage.getDatabase().prepare('UPDATE note_assets SET created_at = ? WHERE id <> ?').run(past, recent.id);

    notes.cleanUp();
    expect(notes.trashItems()).toEqual([]);
    expect(notes.asset(used.id).data.toString()).toBe('image');
    expect(notes.asset(recent.id).mime).toBe('image/png');
    expect(() => notes.asset(unused.id)).toThrow('not found');
  });
});
