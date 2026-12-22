import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  CreateNotePagePayload,
  Notebook,
  NoteAsset,
  NoteColor,
  NoteItemKind,
  NotePage,
  NotePageDetail,
  NoteSearchResult,
  NoteSection,
  NotesTree,
  NoteTask,
  NoteTrashItem,
  NoteVersion,
  NoteVersionDetail,
  SaveNotePagePayload,
} from '@tiger-developer-platform/contracts';

import { StorageService } from '../../core/storage/storage.service';
import { assetIds, EMPTY_DOCUMENT, foldText, readContent, snippetOf, withTask, withTaskChecked } from './note-content';

interface GroupRow {
  id: string;
  notebook_id?: string;
  name: string;
  color: NoteColor;
  position: number;
  deleted_at: string | null;
}

interface PageRow {
  id: string;
  section_id: string;
  parent_id: string | null;
  title: string;
  content_json: string;
  body_text: string;
  favorite: number;
  open_tasks: number;
  done_tasks: number;
  position: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface NewPage {
  id: string;
  sectionId: string;
  parentId: string | null;
  title: string;
  content: Record<string, unknown>;
  favorite?: boolean;
  /** Now when left out. */
  createdAt?: string;
  updatedAt?: string;
}

interface VersionRow {
  id: number;
  title: string;
  content_json: string;
  created_at: string;
}

const TABLES: Record<NoteItemKind, string> = { notebook: 'notebooks', section: 'note_sections', page: 'note_pages' };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** While a page is edited, its earlier content is kept at most this often. */
export const VERSION_INTERVAL_MS = 10 * MINUTE;
export const KEPT_VERSIONS = 50;
/** Deleted items are removed for good after this long. */
export const TRASH_DAYS = 30;
/** An image no page uses is kept this long (undo, unsaved drafts). */
const UNUSED_ASSET_DAYS = 7;
const MAX_RESULTS = 100;
const MAX_TASKS = 500;

const PAGE_FIELDS =
  'p.id, p.section_id, p.parent_id, p.title, p.favorite, p.open_tasks, p.done_tasks, p.position, p.revision, p.created_at, p.updated_at';

/** Pages that are not in the trash, themselves or through what they are in. */
const LIVE_PAGES = `
  WITH RECURSIVE live(id) AS (
    SELECT p.id FROM note_pages p
      JOIN note_sections s ON s.id = p.section_id AND s.deleted_at IS NULL
      JOIN notebooks n ON n.id = s.notebook_id AND n.deleted_at IS NULL
      WHERE p.parent_id IS NULL AND p.deleted_at IS NULL
    UNION ALL
    SELECT p.id FROM note_pages p JOIN live ON p.parent_id = live.id WHERE p.deleted_at IS NULL
  )`;

/** The page and every page under it. */
const SUBTREE = `
  WITH RECURSIVE subtree(id) AS (
    SELECT ?
    UNION ALL
    SELECT p.id FROM note_pages p JOIN subtree ON p.parent_id = subtree.id
  )`;

const now = () => new Date().toISOString();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const toNotebook = (row: GroupRow): Notebook => ({ id: row.id, name: row.name, color: row.color, position: row.position });
const toSection = (row: GroupRow): NoteSection => ({ ...toNotebook(row), notebookId: row.notebook_id! });
const toPage = (row: PageRow): NotePage => ({
  id: row.id,
  sectionId: row.section_id,
  parentId: row.parent_id,
  title: row.title,
  favorite: row.favorite === 1,
  openTasks: row.open_tasks,
  doneTasks: row.done_tasks,
  position: row.position,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** Notebooks with sections of pages, their earlier versions, images and trash. */
@Injectable()
export class NotesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NotesService.name);

  constructor(private readonly storage: StorageService) {}

  private get db() {
    return this.storage.getDatabase();
  }

  onApplicationBootstrap(): void {
    try {
      this.cleanUp();
    } catch (error) {
      this.logger.warn(`Old notes could not be cleaned up: ${String(error)}`);
    }
  }

  /** Removes what was in the trash for TRASH_DAYS, then images nothing uses. */
  cleanUp(): void {
    for (const table of Object.values(TABLES)) this.db.prepare(`DELETE FROM ${table} WHERE deleted_at < ?`).run(ago(TRASH_DAYS * DAY));
    const old = this.db.prepare('SELECT id FROM note_assets WHERE created_at < ?').all(ago(UNUSED_ASSET_DAYS * DAY)) as Array<{ id: string }>;
    if (!old.length) return;
    const used = new Set<string>();
    for (const table of ['note_pages', 'note_page_versions']) {
      const rows = this.db.prepare(`SELECT content_json FROM ${table} WHERE instr(content_json, '"assetId"')`).iterate() as Iterable<{ content_json: string }>;
      for (const row of rows) for (const id of assetIds(row.content_json)) used.add(id);
    }
    const remove = this.db.prepare('DELETE FROM note_assets WHERE id = ?');
    for (const { id } of old) if (!used.has(id)) remove.run(id);
  }

  tree(): NotesTree {
    const notebooks = this.db.prepare('SELECT * FROM notebooks WHERE deleted_at IS NULL ORDER BY position, rowid').all() as GroupRow[];
    const sections = this.db
      .prepare(
        `SELECT s.* FROM note_sections s JOIN notebooks n ON n.id = s.notebook_id AND n.deleted_at IS NULL
         WHERE s.deleted_at IS NULL ORDER BY s.position, s.rowid`,
      )
      .all() as GroupRow[];
    const pages = this.db.prepare(`${LIVE_PAGES} SELECT ${PAGE_FIELDS} FROM note_pages p JOIN live USING (id) ORDER BY p.position, p.rowid`).all() as PageRow[];
    return { notebooks: notebooks.map(toNotebook), sections: sections.map(toSection), pages: pages.map(toPage) };
  }

  // Notebooks and sections

  private group(kind: 'notebook' | 'section', id: string): GroupRow {
    const row = this.db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id = ? AND deleted_at IS NULL`).get(id) as GroupRow | undefined;
    if (!row) throw new NotFoundException(kind === 'notebook' ? 'Notebook not found.' : 'Section not found.');
    return row;
  }

  createNotebook(name: string, color: NoteColor): Notebook {
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO notebooks (id, name, color, position) VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM notebooks))')
      .run(id, name.trim(), color);
    return toNotebook(this.group('notebook', id));
  }

  createSection(notebookId: string, name: string, color: NoteColor): NoteSection {
    this.group('notebook', notebookId);
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO note_sections (id, notebook_id, name, color, position)
         VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM note_sections WHERE notebook_id = ?))`,
      )
      .run(id, notebookId, name.trim(), color, notebookId);
    return toSection(this.group('section', id));
  }

  updateGroup(kind: 'notebook' | 'section', id: string, patch: { name?: string; color?: NoteColor }): void {
    const row = this.group(kind, id);
    this.db.prepare(`UPDATE ${TABLES[kind]} SET name = ?, color = ? WHERE id = ?`).run(patch.name?.trim() || row.name, patch.color ?? row.color, id);
  }

  /** Numbers the items in order, with `id` before `beforeId` (last when null or not among them). */
  private place(kind: NoteItemKind, ids: string[], id: string, beforeId: string | null): void {
    const order = ids.filter((item) => item !== id);
    const index = beforeId ? order.indexOf(beforeId) : -1;
    order.splice(index < 0 ? order.length : index, 0, id);
    const update = this.db.prepare(`UPDATE ${TABLES[kind]} SET position = ? WHERE id = ?`);
    order.forEach((item, position) => update.run(position, item));
  }

  private ids(sql: string, ...values: Array<string | null>): string[] {
    return (this.db.prepare(sql).all(...values) as Array<{ id: string }>).map((row) => row.id);
  }

  moveNotebook(id: string, beforeId: string | null): void {
    this.group('notebook', id);
    this.db.transaction(() => this.place('notebook', this.ids('SELECT id FROM notebooks ORDER BY position, rowid'), id, beforeId))();
  }

  moveSection(id: string, notebookId: string, beforeId: string | null): void {
    this.group('section', id);
    this.group('notebook', notebookId);
    this.db.transaction(() => {
      this.db.prepare('UPDATE note_sections SET notebook_id = ? WHERE id = ?').run(notebookId, id);
      this.place('section', this.ids('SELECT id FROM note_sections WHERE notebook_id = ? ORDER BY position, rowid', notebookId), id, beforeId);
    })();
  }

  // Pages

  private pageRow(id: string): PageRow {
    const row = this.db.prepare(`${LIVE_PAGES} SELECT p.* FROM note_pages p JOIN live USING (id) WHERE p.id = ?`).get(id) as PageRow | undefined;
    if (!row) throw new NotFoundException('Page not found. It may have been deleted.');
    return row;
  }

  page(id: string): NotePageDetail {
    const row = this.pageRow(id);
    return { ...toPage(row), content: JSON.parse(row.content_json) as Record<string, unknown> };
  }

  /** Adds a page after the others under its parent. */
  insertPage(page: NewPage): void {
    const info = readContent(page.content);
    const time = now();
    this.db
      .prepare(
        `INSERT INTO note_pages (id, section_id, parent_id, title, content_json, body_text, search_text, favorite, open_tasks, done_tasks, position, created_at, updated_at)
         VALUES (@id, @sectionId, @parentId, @title, @json, @text, @search, @favorite, @open, @done,
           (SELECT COALESCE(MAX(position), -1) + 1 FROM note_pages WHERE section_id = @sectionId AND parent_id IS @parentId), @createdAt, @updatedAt)`,
      )
      .run({
        id: page.id,
        sectionId: page.sectionId,
        parentId: page.parentId,
        title: page.title,
        json: JSON.stringify(page.content),
        text: info.text,
        search: foldText(`${page.title.normalize('NFC')}\n${info.text}`),
        open: info.openTasks.length,
        done: info.doneTasks,
        favorite: page.favorite ? 1 : 0,
        createdAt: page.createdAt ?? time,
        updatedAt: page.updatedAt ?? time,
      });
  }

  createPage(payload: CreateNotePagePayload): NotePageDetail {
    this.group('section', payload.sectionId);
    const parentId = payload.parentId ?? null;
    if (parentId && this.pageRow(parentId).section_id !== payload.sectionId) throw new BadRequestException('A subpage is in the section of its page.');
    const id = payload.id ?? randomUUID();
    if (this.db.prepare('SELECT id FROM note_pages WHERE id = ?').get(id)) throw new ConflictException('The page already exists.');
    this.insertPage({ id, sectionId: payload.sectionId, parentId, title: payload.title?.trim() ?? '', content: EMPTY_DOCUMENT });
    return this.page(id);
  }

  savePage(id: string, payload: SaveNotePagePayload): NotePage {
    return this.db.transaction(() => {
      const row = this.pageRow(id);
      const title = payload.title ?? row.title;
      if (payload.content) {
        if (payload.revision !== undefined && payload.revision !== row.revision) {
          throw new ConflictException('The page was changed in another window.');
        }
        const json = JSON.stringify(payload.content);
        if (json !== row.content_json) {
          // An overwrite always keeps what it replaces.
          this.keepVersion(row, payload.revision === undefined);
          const info = readContent(payload.content);
          this.db
            .prepare('UPDATE note_pages SET content_json = ?, body_text = ?, open_tasks = ?, done_tasks = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
            .run(json, info.text, info.openTasks.length, info.doneTasks, now(), id);
          row.body_text = info.text;
        }
      }
      if (title !== row.title) this.db.prepare('UPDATE note_pages SET title = ?, updated_at = ? WHERE id = ?').run(title, now(), id);
      if (payload.favorite !== undefined) this.db.prepare('UPDATE note_pages SET favorite = ? WHERE id = ?').run(payload.favorite ? 1 : 0, id);
      this.db.prepare('UPDATE note_pages SET search_text = ? WHERE id = ?').run(foldText(`${title.normalize('NFC')}\n${row.body_text}`), id);
      return toPage(this.pageRow(id));
    })();
  }

  /** Keeps the content about to be replaced, unless one was kept a short time ago. */
  private keepVersion(row: PageRow, always: boolean): void {
    if (!row.body_text.trim() && !row.content_json.includes('"assetId"')) return;
    const last = this.db.prepare('SELECT saved_at FROM note_page_versions WHERE page_id = ? ORDER BY id DESC LIMIT 1').get(row.id) as { saved_at: string } | undefined;
    if (!always && last && last.saved_at > ago(VERSION_INTERVAL_MS)) return;
    this.db
      .prepare('INSERT INTO note_page_versions (page_id, title, content_json, created_at, saved_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.title, row.content_json, row.updated_at, now());
    this.db
      .prepare('DELETE FROM note_page_versions WHERE page_id = ? AND id NOT IN (SELECT id FROM note_page_versions WHERE page_id = ? ORDER BY id DESC LIMIT ?)')
      .run(row.id, row.id, KEPT_VERSIONS);
  }

  movePage(id: string, target: { sectionId: string; parentId: string | null; beforeId: string | null }): void {
    this.pageRow(id);
    this.group('section', target.sectionId);
    this.db.transaction(() => {
      const subtree = this.ids(`${SUBTREE} SELECT id FROM subtree`, id);
      if (target.parentId) {
        if (subtree.includes(target.parentId)) throw new BadRequestException('A page cannot be moved under itself.');
        if (this.pageRow(target.parentId).section_id !== target.sectionId) throw new BadRequestException('A subpage is in the section of its page.');
      }
      const setSection = this.db.prepare('UPDATE note_pages SET section_id = ? WHERE id = ?');
      for (const item of subtree) setSection.run(target.sectionId, item);
      this.db.prepare('UPDATE note_pages SET parent_id = ? WHERE id = ?').run(target.parentId, id);
      const siblings = this.ids('SELECT id FROM note_pages WHERE section_id = ? AND parent_id IS ? ORDER BY position, rowid', target.sectionId, target.parentId);
      this.place('page', siblings, id, target.beforeId);
    })();
  }

  /** Copies the page (without its subpages) right after it. */
  duplicatePage(id: string): NotePage {
    return this.db.transaction(() => {
      const row = this.pageRow(id);
      const copy = randomUUID();
      const title = `${row.title || 'Untitled page'} copy`;
      this.insertPage({ id: copy, sectionId: row.section_id, parentId: row.parent_id, title, content: JSON.parse(row.content_json) as Record<string, unknown> });
      const siblings = this.ids('SELECT id FROM note_pages WHERE section_id = ? AND parent_id IS ? ORDER BY position, rowid', row.section_id, row.parent_id);
      this.place('page', siblings, copy, siblings[siblings.indexOf(id) + 1] ?? null);
      return toPage(this.pageRow(copy));
    })();
  }

  versions(pageId: string): NoteVersion[] {
    this.pageRow(pageId);
    const rows = this.db.prepare('SELECT id, title, created_at FROM note_page_versions WHERE page_id = ? ORDER BY id DESC').all(pageId) as VersionRow[];
    return rows.map((row) => ({ id: row.id, title: row.title, createdAt: row.created_at }));
  }

  version(pageId: string, id: number): NoteVersionDetail {
    this.pageRow(pageId);
    const row = this.db.prepare('SELECT * FROM note_page_versions WHERE page_id = ? AND id = ?').get(pageId, id) as VersionRow | undefined;
    if (!row) throw new NotFoundException('Version not found.');
    return { id: row.id, title: row.title, createdAt: row.created_at, content: JSON.parse(row.content_json) as Record<string, unknown> };
  }

  /** Pages with every word of the query in their title or text; title matches first. */
  search(query: string): NoteSearchResult[] {
    const words = foldText(query.normalize('NFC')).split(/\s+/).filter(Boolean).slice(0, 10);
    if (!words.length) return [];
    const rows = this.db
      .prepare(
        `${LIVE_PAGES} SELECT p.* FROM note_pages p JOIN live USING (id)
         WHERE ${words.map(() => 'instr(p.search_text, ?) > 0').join(' AND ')} ORDER BY p.updated_at DESC`,
      )
      .all(...words) as PageRow[];
    const inTitle = (row: PageRow) => {
      const title = foldText(row.title.normalize('NFC'));
      return words.every((word) => title.includes(word));
    };
    return [...rows.filter(inTitle), ...rows.filter((row) => !inTitle(row))]
      .slice(0, MAX_RESULTS)
      .map((row) => ({ pageId: row.id, title: row.title, snippet: snippetOf(row.body_text, words), updatedAt: row.updated_at }));
  }

  /** Unchecked tasks of every page, the pages changed last first. */
  tasks(): NoteTask[] {
    const rows = this.db
      .prepare(`${LIVE_PAGES} SELECT p.id, p.title, p.content_json FROM note_pages p JOIN live USING (id) WHERE p.open_tasks > 0 ORDER BY p.updated_at DESC`)
      .all() as PageRow[];
    return rows
      .flatMap((row) =>
        readContent(JSON.parse(row.content_json) as Record<string, unknown>).openTasks.map((task) => ({ pageId: row.id, pageTitle: row.title, ...task })),
      )
      .filter((task) => task.text)
      .slice(0, MAX_TASKS);
  }

  /** Adds an unchecked task at the end of the page. */
  addTask(pageId: string, text: string): NotePage {
    const { content, revision } = this.page(pageId);
    return this.savePage(pageId, { content: withTask(content, text.trim()), revision });
  }

  checkTask(pageId: string, task: { index: number; text: string }, checked: boolean): NotePage {
    const { content, revision } = this.page(pageId);
    const changed = withTaskChecked(content, task, checked);
    if (!changed) throw new ConflictException('The page was changed and the task is no longer there.');
    return this.savePage(pageId, { content: changed, revision });
  }

  // Trash

  /** Moves the item to the trash; what is in it goes with it. */
  trash(kind: NoteItemKind, id: string): void {
    if (kind === 'page') this.pageRow(id);
    else this.group(kind, id);
    this.db.prepare(`UPDATE ${TABLES[kind]} SET deleted_at = ? WHERE id = ?`).run(now(), id);
  }

  trashItems(): NoteTrashItem[] {
    return this.db
      .prepare(
        `SELECT 'notebook' AS kind, id, name, '' AS location, deleted_at AS deletedAt FROM notebooks WHERE deleted_at IS NOT NULL
         UNION ALL
         SELECT 'section', s.id, s.name, n.name, s.deleted_at FROM note_sections s JOIN notebooks n ON n.id = s.notebook_id WHERE s.deleted_at IS NOT NULL
         UNION ALL
         SELECT 'page', p.id, p.title, n.name || ' / ' || s.name, p.deleted_at FROM note_pages p
           JOIN note_sections s ON s.id = p.section_id JOIN notebooks n ON n.id = s.notebook_id WHERE p.deleted_at IS NOT NULL
         ORDER BY deletedAt DESC`,
      )
      .all() as NoteTrashItem[];
  }

  private inTrash(kind: NoteItemKind, id: string): void {
    if (!this.db.prepare(`SELECT id FROM ${TABLES[kind]} WHERE id = ? AND deleted_at IS NOT NULL`).get(id)) {
      throw new NotFoundException('The item is not in the trash.');
    }
  }

  /**
   * Puts an item back, with the section and notebook it is in when they were
   * deleted too. A subpage whose page is still in the trash goes to the top
   * of the section.
   */
  restore(kind: NoteItemKind, id: string): void {
    this.inTrash(kind, id);
    this.db.transaction(() => {
      this.db.prepare(`UPDATE ${TABLES[kind]} SET deleted_at = NULL WHERE id = ?`).run(id);
      if (kind === 'page') {
        const page = this.db.prepare('SELECT section_id, parent_id FROM note_pages WHERE id = ?').get(id) as PageRow;
        this.db.prepare('UPDATE note_sections SET deleted_at = NULL WHERE id = ?').run(page.section_id);
        this.restoreNotebookOf(page.section_id);
        const live = this.db.prepare(`${LIVE_PAGES} SELECT id FROM live WHERE id = ?`).get(id);
        if (!live) this.db.prepare('UPDATE note_pages SET parent_id = NULL WHERE id = ?').run(id);
      }
      if (kind === 'section') this.restoreNotebookOf(id);
    })();
  }

  private restoreNotebookOf(sectionId: string): void {
    this.db.prepare('UPDATE notebooks SET deleted_at = NULL WHERE id = (SELECT notebook_id FROM note_sections WHERE id = ?)').run(sectionId);
  }

  /** Removes an item of the trash for good. */
  purge(kind: NoteItemKind, id: string): void {
    this.inTrash(kind, id);
    this.db.prepare(`DELETE FROM ${TABLES[kind]} WHERE id = ?`).run(id);
  }

  emptyTrash(): void {
    this.db.transaction(() => {
      for (const table of Object.values(TABLES)) this.db.prepare(`DELETE FROM ${table} WHERE deleted_at IS NOT NULL`).run();
    })();
  }

  // Images

  createAsset(mime: string, base64: string): NoteAsset {
    const id = randomUUID();
    this.db.prepare('INSERT INTO note_assets (id, mime, data, created_at) VALUES (?, ?, ?, ?)').run(id, mime, Buffer.from(base64, 'base64'), now());
    return { id };
  }

  asset(id: string): { mime: string; data: Buffer } {
    const row = this.db.prepare('SELECT mime, data FROM note_assets WHERE id = ?').get(id) as { mime: string; data: Buffer } | undefined;
    if (!row) throw new NotFoundException('Image not found.');
    return row;
  }
}
