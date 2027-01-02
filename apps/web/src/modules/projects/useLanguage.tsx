import { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { LanguageSource, Project } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { errorMessage } from '../../core/api/client';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import type { MenuEntry } from '../../core/lib/menu';
import { projectsApi } from './api';
import { PlacesDialog, RenameDialog, SourceDialog, type FoundPlace } from './components/LanguageDialogs';
import { documents, type TextPlace } from './lib/documents';
import { fromBase64, readFile, toBase64, writeFile } from './lib/encoding';
import type { LanguageAction } from './lib/languageFeatures';
import { languageServers } from './lib/languageServers';
import { offsetOf, placesOf, renameIn, type Place, type Position, type TextEdit } from './lib/languageText';
import { folderOf, join, nameOf } from './lib/paths';
import type { ProjectFileTab } from './tabs';
import type { TreeItem } from './useProjects';

type Dialog =
  | { kind: 'references'; tab: ProjectFileTab; name: string; places: FoundPlace[]; outside: number }
  | { kind: 'rename'; tab: ProjectFileTab; name: string; offset: number }
  | { kind: 'source'; source: LanguageSource; position: Position };

interface LanguageOptions {
  projects: Project[] | null;
  tabOf: (id: string) => ProjectFileTab | undefined;
  openFile: (item: TreeItem, place: TextPlace) => void;
  saveFile: (id: string) => Promise<boolean>;
  moveEntry: (item: TreeItem, to: string) => Promise<void>;
}

const placeOf = ({ line, character }: Position): TextPlace => ({ line: line + 1, column: character });
const toText = (text: string) => Text.of(text.split('\n'));

/** The name at the cursor. */
function nameAt(view: EditorView) {
  const word = view.state.wordAt(view.state.selection.main.head);
  return word && { name: view.state.sliceDoc(word.from, word.to), offset: word.from };
}

async function readText(projectId: string, path: string) {
  const file = await projectsApi.read(projectId, path);
  const content = readFile(fromBase64(file.data));
  if (!content) throw new Error(`${path} is not a text file.`);
  return { ...content, version: file.version };
}

/** What language servers do beyond the text of one file: definitions, references and new names. */
export function useLanguage({ projects, tabOf, openFile, saveFile, moveEntry }: LanguageOptions) {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  /** An answer that comes when the user is somewhere else already is not shown. */
  const asked = useRef<{ head: number } | null>(null);
  const isOld = (view: EditorView, question: typeof asked.current) => asked.current !== question || view.state.selection.main.head !== question?.head || !view.hasFocus;

  useEffect(() => {
    if (projects) languageServers.setProjects(new Map(projects.map(({ id, trusted }) => [id, trusted])));
  }, [projects]);

  const textOf = async (projectId: string, path: string) => documents.ofFile(projectId, path)[0]?.view.state.doc ?? toText((await readText(projectId, path)).text);

  const showReferences = async (tab: ProjectFileTab, name: string, found: Place[]) => {
    const inside = found.flatMap(({ uri, range }) => {
      const path = languageServers.pathOf(tab.id, uri);
      return path === null ? [] : [{ path, range }];
    });
    const texts = new Map(await Promise.all([...new Set(inside.map(({ path }) => path))].map(async (path) => [path, await textOf(tab.projectId, path).catch(() => null)] as const)));
    const places = inside.flatMap(({ path, range: { start, end } }): FoundPlace[] => {
      const doc = texts.get(path);
      if (!doc) return [];
      return [{ path, ...start, text: doc.lineAt(offsetOf(doc, start)).text, length: end.line === start.line ? end.character - start.character : name.length }];
    });
    const order = (path: string) => (path === tab.path ? '' : path);
    places.sort((a, b) => order(a.path).localeCompare(order(b.path)) || a.line - b.line || a.character - b.character);
    setDialog({ kind: 'references', tab, name, places, outside: found.length - inside.length });
  };

  const goToDefinition = async (tab: ProjectFileTab, view: EditorView, isOld: () => boolean) => {
    const offset = view.state.selection.main.head;
    const [place] = placesOf(await languageServers.ask(tab.id, 'textDocument/definition', offset));
    if (!place || isOld()) return;
    const path = languageServers.pathOf(tab.id, place.uri);
    if (path === null) {
      const source = await languageServers.source(tab.id, place.uri);
      if (!isOld()) setDialog({ kind: 'source', source, position: place.range.start });
    } else if (path === tab.path) documents.reveal(tab.id, placeOf(place.range.start));
    else openFile({ projectId: tab.projectId, path }, placeOf(place.range.start));
  };

  const findReferences = async (tab: ProjectFileTab, view: EditorView, isOld: () => boolean) => {
    const at = nameAt(view);
    if (!at) return;
    const found = placesOf(await languageServers.ask(tab.id, 'textDocument/references', at.offset, { context: { includeDeclaration: true } }));
    if (isOld()) return;
    if (found.length) await showReferences(tab, at.name, found);
    else await alertDialog(`Nothing was found for "${at.name}".`);
  };

  const rename = async (tab: ProjectFileTab, name: string, offset: number, newName: string) => {
    const answer = (await languageServers.ask(tab.id, 'textDocument/rename', offset, { newName })) as { changes?: Record<string, TextEdit[]>; documentChanges?: Array<{ textDocument?: { uri: string }; edits?: TextEdit[] }> } | null;
    const all = [...Object.entries(answer?.changes ?? {}), ...(answer?.documentChanges ?? []).flatMap(({ textDocument, edits }) => (textDocument && edits ? [[textDocument.uri, edits] as const] : []))].filter(([, edits]) => edits.length);
    if (!all.length) throw new Error('This cannot be renamed.');
    const files = await Promise.all(
      all.map(async ([uri, edits]) => {
        const path = languageServers.pathOf(tab.id, uri);
        if (path === null) throw new Error('It is also used outside of the project.');
        const open = documents.ofFile(tab.projectId, path);
        const disk = open.length ? null : await readText(tab.projectId, path);
        const texts = open.length ? open.map(({ view }) => view.state.doc) : [toText(disk!.text)];
        const changes = texts.map((doc) => renameIn(doc, edits, name));
        // All or nothing: nothing has been written yet.
        if (changes.includes(null)) throw new Error(`${path} is open with other changes, here or in another window. Save them first.`);
        return { path, open, disk, doc: texts[0], changes: changes as Array<NonNullable<(typeof changes)[number]>> };
      }),
    );
    const places = files.reduce((sum, { changes }) => sum + changes[0].length, 0);
    if (files.length > 1 && !(await confirmDialog({ title: 'Rename Symbol', message: `Rename "${name}" to "${newName}" in ${places} places of ${files.length} files?\n\n${files.slice(0, 12).map(({ path }) => path).join('\n')}${files.length > 12 ? '\n…' : ''}`, confirmLabel: 'Rename' }))) return;
    for (const { path, open, disk, doc, changes } of files) {
      if (disk) {
        let text = '';
        let at = 0;
        for (const { from, to, insert } of changes[0]) {
          text += doc.sliceString(at, from) + insert;
          at = to;
        }
        text += doc.sliceString(at);
        await projectsApi.save(tab.projectId, { path, data: toBase64(writeFile({ ...disk, text })), version: disk.version });
      }
      for (const [index, { id, view, dirty }] of open.entries()) {
        view.dispatch({ changes: changes[index], userEvent: 'rename' });
        // Files with other changes stay as they are, for the user to save.
        if (!dirty && index === 0) await saveFile(id);
      }
    }
    // A public class of Java has the name of its file.
    const own = files.find(({ path, doc, changes }) => nameOf(path) === `${name}.java` && changes[0].some(({ from }) => /\b(class|interface|enum|record)\s+$/.test(doc.sliceString(Math.max(0, from - 40), from))));
    if (own) await moveEntry({ projectId: tab.projectId, path: own.path }, join(folderOf(own.path), `${newName}.java`));
  };

  const fail = (error: unknown, title: string) => void alertDialog({ title, message: errorMessage(error, String((error as { message?: string } | null)?.message ?? 'The language server gave no answer.')) });

  const act = async (id: string, action: LanguageAction) => {
    const tab = tabOf(id);
    const view = documents.viewOf(id);
    if (!tab || !view) return;
    view.focus();
    const question = { head: view.state.selection.main.head };
    asked.current = question;
    const old = () => isOld(view, question);
    try {
      if (action === 'definition') await goToDefinition(tab, view, old);
      else if (action === 'references') await findReferences(tab, view, old);
      else {
        const at = nameAt(view);
        if (at) setDialog({ kind: 'rename', tab, ...at });
      }
    } catch (error) {
      if (!old()) fail(error, { definition: 'Go to Definition', references: 'Find References', rename: 'Rename Symbol' }[action]);
    }
  };
  const latest = useRef(act);
  useEffect(() => {
    latest.current = act;
  });
  useEffect(() => languageServers.setActionListener((id, action) => void latest.current(id, action)), []);

  const menuOf = (tab: ProjectFileTab, view: EditorView): MenuEntry[] => {
    if (languageServers.statusOf(tab.id).state !== 'ready') return [];
    const none = nameAt(view) === null;
    return [
      { label: 'Go to Definition', shortcut: 'F12', disabled: none, onSelect: () => void act(tab.id, 'definition') },
      { label: 'Find References', shortcut: 'Shift+F12', disabled: none, onSelect: () => void act(tab.id, 'references') },
      { label: 'Rename Symbol…', shortcut: 'F2', disabled: none, onSelect: () => void act(tab.id, 'rename') },
      { separator: true },
    ];
  };

  let overlay: ReactNode = null;
  if (dialog?.kind === 'references') {
    const { tab, name, places, outside } = dialog;
    overlay = (
      <PlacesDialog
        name={name}
        places={places}
        outside={outside}
        onClose={close}
        onOpen={(place) => {
          close();
          openFile({ projectId: tab.projectId, path: place.path }, placeOf(place));
        }}
      />
    );
  } else if (dialog?.kind === 'rename') {
    const { tab, name, offset } = dialog;
    overlay = (
      <RenameDialog
        name={name}
        onClose={close}
        onRename={(next) => {
          close();
          documents.viewOf(tab.id)?.focus();
          rename(tab, name, offset, next).catch((error: unknown) => fail(error, 'Rename Symbol'));
        }}
      />
    );
  } else if (dialog?.kind === 'source') overlay = <SourceDialog source={dialog.source} position={dialog.position} onClose={close} />;

  return { menuOf, overlay };
}
