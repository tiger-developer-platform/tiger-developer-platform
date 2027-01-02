import { completeAnyWord } from '@codemirror/autocomplete';
import { indentWithTab } from '@codemirror/commands';
import { indentUnit } from '@codemirror/language';
import { gotoLine } from '@codemirror/search';
import { Compartment, EditorState, Prec, Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';

import { ApiError, errorMessage } from '../../../core/api/client';
import { codeThemeExtension } from '../../../core/lib/codeTheme';
import { findWidget } from '../../../core/lib/editorSearch';
import type { ResolvedTheme } from '../../../core/lib/theme';
import { projectsApi } from '../api';
import { findIndent, fromBase64, readFile, toBase64, writeFile, type Encoding, type LineEnding } from './encoding';
import { imageType, languageOf } from './languages';
import { languageServers } from './languageServers';
import { runGutter } from './runGutter';

/**
 * The open files of this window, by tab. They live outside of React, so that the
 * text and its history do not depend on what is drawn.
 */

/** Changes that are kept with the tab until the file is saved. */
export interface Draft {
  text: string;
  /** The version of the file that was changed; null for a file that is not there. */
  version: string | null;
  encoding: Encoding;
  lineEnding: LineEnding;
}

/** Larger changes are not kept: the place for all tabs is a few megabytes. */
const MAX_DRAFT = 300_000;

export interface DocumentStatus {
  state: 'loading' | 'text' | 'image' | 'error';
  error?: string;
  /** Address of the picture. */
  image?: string;
  dirty: boolean;
  saving: boolean;
  /** The file on disk, compared with the one that was opened. */
  disk: 'same' | 'changed' | 'deleted';
  encoding: Encoding;
  lineEnding: LineEnding;
  indent: string;
  line: number;
  column: number;
  selected: number;
}

/** From 1; the column as an offset in the line, so from 0. */
export interface TextPlace {
  line: number;
  column?: number;
}

interface OpenDocument {
  id: string;
  projectId: string;
  path: string;
  status: DocumentStatus;
  view: EditorView | null;
  /** As it is on disk. */
  saved: { text: Text; encoding: Encoding; lineEnding: LineEnding };
  version: string | null;
  stamp: string | null;
  /** Where to go once it is loaded. */
  goTo: TextPlace | null;
  focus: boolean;
}

const NEW_STATUS: DocumentStatus = { state: 'loading', dirty: false, saving: false, disk: 'same', encoding: 'UTF-8', lineEnding: 'LF', indent: '  ', line: 1, column: 1, selected: 0 };

const open = new Map<string, OpenDocument>();
/** Where to go in documents that are not open yet. */
const waiting = new Map<string, TextPlace | null>();
const listeners = new Set<() => void>();
/** What the tabs show; a new object only when it has changed, as the whole window is drawn for it. */
let summary: Record<string, Pick<DocumentStatus, 'dirty' | 'disk'>> = {};
let theme: ResolvedTheme = 'dark';
let wrap = false;
/** Called when the text or what it is saved as has changed. */
let onEdit: (id: string) => void = () => undefined;
/** Called for the button beside a line that starts a program; null where nothing can be run. */
let onRun: ((id: string, line: number) => void) | null = null;

const themeSlot = new Compartment();
const wrapSlot = new Compartment();
const languageSlot = new Compartment();
const indentSlot = new Compartment();
const runSlot = new Compartment();
const serverSlot = new Compartment();
const runButtons = (doc: OpenDocument) => (onRun ? runGutter(doc.path, (line) => onRun?.(doc.id, line)) : []);
const wrapping = () => (wrap ? EditorView.lineWrapping : []);

function update(doc: OpenDocument, patch: Partial<DocumentStatus>) {
  if (open.get(doc.id) !== doc) return;
  const before = doc.status;
  doc.status = { ...before, ...patch };
  if (!summary[doc.id] || before.dirty !== doc.status.dirty || before.disk !== doc.status.disk) summary = { ...summary, [doc.id]: { dirty: doc.status.dirty, disk: doc.status.disk } };
  for (const listener of listeners) listener();
}

const textOf = (doc: OpenDocument) => doc.view?.state.doc ?? doc.saved.text;
const isDirty = (doc: OpenDocument) => !textOf(doc).eq(doc.saved.text) || doc.status.encoding !== doc.saved.encoding || doc.status.lineEnding !== doc.saved.lineEnding;
const toText = (text: string) => Text.of(text.split('\n'));

function edited(doc: OpenDocument, patch: Partial<DocumentStatus> = {}) {
  update(doc, patch);
  update(doc, { dirty: isDirty(doc) });
  onEdit(doc.id);
}

function createView(doc: OpenDocument, text: Text): EditorView {
  return new EditorView({
    state: EditorState.create({
      doc: text,
      extensions: [
        // Left of the line numbers.
        runSlot.of(runButtons(doc)),
        basicSetup,
        findWidget(),
        // On Windows and Linux, Ctrl+G would otherwise find the next match.
        Prec.highest(keymap.of([{ key: 'Ctrl-g', run: gotoLine, preventDefault: true }])),
        keymap.of([indentWithTab]),
        EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
        EditorView.contentAttributes.of({ 'aria-label': doc.path, spellcheck: 'false' }),
        EditorView.updateListener.of((change) => {
          const patch: Partial<DocumentStatus> = {};
          if (change.docChanged || change.selectionSet) {
            const { main } = change.state.selection;
            const line = change.state.doc.lineAt(main.head);
            Object.assign(patch, { line: line.number, column: main.head - line.from + 1, selected: main.to - main.from });
          }
          if (change.docChanged) edited(doc, patch);
          else if (change.selectionSet) update(doc, patch);
        }),
        themeSlot.of(codeThemeExtension(theme)),
        wrapSlot.of(wrapping()),
        languageSlot.of([]),
        serverSlot.of([]),
        indentSlot.of([indentUnit.of(doc.status.indent), EditorState.tabSize.of(4)]),
      ],
    }),
  });
}

async function loadLanguage(doc: OpenDocument) {
  const { path } = doc;
  const extension = (await languageOf(path).load?.().catch(() => null)) ?? [];
  if (doc.path === path && open.get(doc.id) === doc) doc.view?.dispatch({ effects: languageSlot.reconfigure(extension) });
}

/** Completion, errors and definitions, when there is a language server for it. */
function connect(doc: OpenDocument) {
  const { id, projectId, path, view } = doc;
  if (view) languageServers.open({ id, projectId, path, view, apply: (extension) => view.dispatch({ effects: serverSlot.reconfigure(extension) }) });
}

/** Puts in another text, changing only what differs: the cursor and the history stay. */
function replaceText(view: EditorView, text: string) {
  const before = view.state.doc.toString();
  if (before === text) return;
  const shorter = Math.min(before.length, text.length);
  let start = 0;
  while (start < shorter && before[start] === text[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === text[text.length - 1 - end]) end++;
  view.dispatch({ changes: { from: start, to: before.length - end, insert: text.slice(start, text.length - end) } });
}

function jump(doc: OpenDocument) {
  const { view, goTo } = doc;
  if (!view) return;
  if (goTo !== null) {
    const { from, to } = view.state.doc.line(Math.max(1, Math.min(goTo.line, view.state.doc.lines)));
    const at = Math.min(from + (goTo.column ?? 0), to);
    view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) });
    doc.goTo = null;
  }
  if (doc.focus && view.dom.isConnected) {
    view.focus();
    doc.focus = false;
  }
}

const isGone = (error: unknown) => error instanceof ApiError && error.status === 404;

async function load(doc: OpenDocument, draft: Draft | undefined) {
  try {
    const file = await projectsApi.read(doc.projectId, doc.path).catch((error: unknown) => {
      // The changes are still there when the file is not.
      if (draft && isGone(error)) return null;
      throw error;
    });
    if (open.get(doc.id) !== doc) return;
    const type = imageType(doc.path);
    if (file && type) {
      doc.stamp = file.stamp;
      update(doc, { state: 'image', image: URL.createObjectURL(new Blob([fromBase64(file.data)], { type })) });
      return;
    }
    const content = file ? readFile(fromBase64(file.data)) : { text: '', encoding: draft!.encoding, lineEnding: draft!.lineEnding };
    if (!content) {
      update(doc, { state: 'error', error: 'This is not a text file.' });
      return;
    }
    const { text, encoding, lineEnding } = content;
    doc.saved = { text: toText(text), encoding, lineEnding };
    doc.version = draft ? draft.version : file!.version;
    doc.stamp = file?.stamp ?? null;
    doc.status = { ...doc.status, encoding: draft?.encoding ?? encoding, lineEnding: draft?.lineEnding ?? lineEnding, indent: findIndent(draft?.text ?? text) ?? '  ' };
    doc.view = createView(doc, draft ? toText(draft.text) : doc.saved.text);
    update(doc, { state: 'text', dirty: isDirty(doc), disk: !file ? 'deleted' : doc.version === file.version ? 'same' : 'changed' });
    void loadLanguage(doc);
    connect(doc);
  } catch (error) {
    update(doc, { state: 'error', error: errorMessage(error, 'The file could not be opened.') });
  }
}

/** Takes over what is on disk; changes that are not saved stay, and the user is asked. */
async function takeFromDisk(doc: OpenDocument, discard: boolean) {
  let file;
  try {
    file = await projectsApi.read(doc.projectId, doc.path);
  } catch (error) {
    if (isGone(error)) update(doc, { disk: 'deleted' });
    else if (discard) throw error;
    return;
  }
  if (!doc.view || open.get(doc.id) !== doc || doc.status.saving) return;
  doc.stamp = file.stamp;
  if (file.version === doc.version && !discard) {
    update(doc, { disk: 'same' });
    return;
  }
  const content = readFile(fromBase64(file.data));
  if (!content || (doc.status.dirty && !discard)) {
    update(doc, { disk: 'changed' });
    return;
  }
  const { text, encoding, lineEnding } = content;
  doc.version = file.version;
  doc.saved = { text: toText(text), encoding, lineEnding };
  replaceText(doc.view, text);
  edited(doc, { encoding, lineEnding, disk: 'same' });
}

export const documents = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  getSummary: () => summary,
  statusOf: (id: string) => open.get(id)?.status ?? NEW_STATUS,
  /** The open texts of a file, which can be in several tabs. */
  ofFile: (projectId: string, path: string) => [...open.values()].filter((doc) => doc.projectId === projectId && doc.path === path && doc.view).map(({ id, view, status }) => ({ id, view: view!, dirty: status.dirty })),
  viewOf: (id: string) => open.get(id)?.view ?? null,
  setEditListener(listener: typeof onEdit) {
    onEdit = listener;
  },
  setRunListener(listener: typeof onRun) {
    onRun = listener;
  },
  /** Changes only what differs: the cursor and the history stay. */
  setText(id: string, text: string) {
    const view = open.get(id)?.view;
    if (view) replaceText(view, text);
  },

  /** Opens the file of a tab, unless it is open. */
  open({ id, projectId, path, draft }: { id: string; projectId: string; path: string; draft?: Draft }) {
    const known = open.get(id);
    if (known && known.projectId === projectId && known.path === path && known.status.state !== 'error') return;
    documents.close(id);
    const text = Text.empty;
    const doc: OpenDocument = { id, projectId, path, status: NEW_STATUS, view: null, saved: { text, encoding: 'UTF-8', lineEnding: 'LF' }, version: null, stamp: null, goTo: waiting.get(id) ?? null, focus: waiting.has(id) };
    waiting.delete(id);
    open.set(id, doc);
    update(doc, {});
    void load(doc, draft);
  },

  close(id: string) {
    const doc = open.get(id);
    if (!doc) return;
    open.delete(id);
    languageServers.close(id);
    doc.view?.destroy();
    if (doc.status.image) URL.revokeObjectURL(doc.status.image);
    summary = Object.fromEntries(Object.entries(summary).filter(([key]) => key !== id));
    for (const listener of listeners) listener();
  },

  /** Closes what has no tab anymore. */
  keep(ids: ReadonlySet<string>) {
    for (const id of [...open.keys()]) if (!ids.has(id)) documents.close(id);
  },

  renamed(id: string, path: string) {
    const doc = open.get(id);
    if (!doc) return;
    doc.path = path;
    update(doc, {});
    doc.view?.dispatch({ effects: runSlot.reconfigure(runButtons(doc)) });
    void loadLanguage(doc);
    connect(doc);
  },

  /** Shows a place, and takes the focus; also before the file is loaded. */
  reveal(id: string, place: TextPlace | null) {
    const doc = open.get(id);
    if (!doc) {
      waiting.set(id, place);
      return;
    }
    doc.goTo = place;
    doc.focus = true;
    jump(doc);
  },

  /** The editor is on the page. */
  shown(id: string) {
    const doc = open.get(id);
    if (doc) jump(doc);
  },

  setTheme(next: ResolvedTheme) {
    if (next === theme) return;
    theme = next;
    for (const { view } of open.values()) view?.dispatch({ effects: themeSlot.reconfigure(codeThemeExtension(theme)) });
  },

  setWrap(next: boolean) {
    if (next === wrap) return;
    wrap = next;
    for (const { view } of open.values()) view?.dispatch({ effects: wrapSlot.reconfigure(wrapping()) });
  },

  setFormat(id: string, format: { encoding?: Encoding; lineEnding?: LineEnding }) {
    const doc = open.get(id);
    if (doc) edited(doc, format);
  },

  /** What to keep with the tab; `stored` while the document has not been loaded. */
  draftOf(id: string, stored?: Draft): Draft | undefined {
    const doc = open.get(id);
    if (!doc || doc.status.state !== 'text') return stored;
    if (!doc.status.dirty || textOf(doc).length > MAX_DRAFT) return undefined;
    return { text: textOf(doc).toString(), version: doc.version, encoding: doc.status.encoding, lineEnding: doc.status.lineEnding };
  },

  hasUnstoredChanges(id: string): boolean {
    const doc = open.get(id);
    return Boolean(doc?.status.dirty && textOf(doc).length > MAX_DRAFT);
  },

  textOf(id: string): string {
    const doc = open.get(id);
    return doc ? textOf(doc).toString() : '';
  },

  /** False when the file has changed meanwhile, which the editor then shows; fails when it cannot be written. */
  async save(id: string, overwrite = false): Promise<boolean> {
    const doc = open.get(id);
    if (!doc || doc.status.state !== 'text') return true;
    if (doc.status.saving) return false;
    const text = textOf(doc);
    const { encoding, lineEnding, disk } = doc.status;
    const { path } = doc;
    const data = toBase64(writeFile({ text: text.toString(), encoding, lineEnding }));
    update(doc, { saving: true });
    try {
      // The user has seen that it was deleted.
      const { version, stamp } = await projectsApi.save(doc.projectId, { path, data, version: disk === 'deleted' ? null : doc.version, overwrite });
      Object.assign(doc, { version, stamp, saved: { text, encoding, lineEnding } });
      update(doc, { saving: false, disk: 'same' });
      edited(doc);
      return true;
    } catch (error) {
      update(doc, { saving: false });
      if (!(error instanceof ApiError) || error.details.code !== 'FILE_CHANGED') throw error;
      await takeFromDisk(doc, false);
      return false;
    }
  },

  /** Gives up the changes for what is on disk. */
  async revert(id: string): Promise<void> {
    const doc = open.get(id);
    if (doc) await takeFromDisk(doc, true);
  },

  /** Looks whether files were changed by other programs. */
  async check(): Promise<void> {
    const docs = [...open.values()].filter((doc) => doc.status.state === 'text');
    if (docs.length === 0) return;
    const stamps = await projectsApi.stamps(docs.map(({ projectId, path }) => ({ projectId, path })));
    await Promise.all(
      docs.map(async (doc, index) => {
        const { stamp, path } = stamps[index];
        if (doc.status.saving || doc.path !== path) return;
        if (stamp === null) update(doc, { disk: 'deleted' });
        else if (stamp !== doc.stamp || doc.status.disk === 'deleted') await takeFromDisk(doc, false);
      }),
    );
  },
};
