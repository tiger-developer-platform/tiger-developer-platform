import { EditorState } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import type { LanguageSource } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState } from 'react';

import Modal, { inputClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { codeThemeExtension } from '../../../core/lib/codeTheme';
import { useTheme } from '../../../core/lib/theme';
import { languageOf } from '../lib/languages';
import { offsetOf, type Position } from '../lib/languageText';
import { folderOf, nameOf } from '../lib/paths';
import { FileIcon } from './ui';

/** A place in a file of the project, with its line. */
export interface FoundPlace extends Position {
  path: string;
  text: string;
  /** Characters of the name in the line. */
  length: number;
}

interface PlacesDialogProps {
  name: string;
  places: FoundPlace[];
  /** In libraries, which are not listed. */
  outside: number;
  onOpen: (place: FoundPlace) => void;
  onClose: () => void;
}

/** Where a name is used, by file. */
export function PlacesDialog({ name, places, outside, onOpen, onClose }: PlacesDialogProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => listRef.current?.querySelector('button')?.focus(), []);
  const files = [...new Set(places.map(({ path }) => path))];
  const move = (by: number) => {
    const buttons = [...listRef.current!.querySelectorAll('button')];
    buttons[buttons.indexOf(document.activeElement as HTMLButtonElement) + by]?.focus();
  };
  const subtitle = `${places.length} ${places.length === 1 ? 'place' : 'places'} in ${files.length} ${files.length === 1 ? 'file' : 'files'}${outside ? `, and ${outside} outside of the project` : ''}`;
  return (
    <Modal title={`References to "${name}"`} subtitle={subtitle} onClose={onClose} widthClass="max-w-[820px]">
      <div
        ref={listRef}
        className="py-2 text-xs"
        onKeyDown={(event) => {
          const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (!by) return;
          event.preventDefault();
          move(by);
        }}
      >
        {files.map((path) => (
          <section key={path} className="pb-2">
            <h3 className="flex items-center gap-2 px-4 py-1 text-(--c-d5d8df)">
              <FileIcon path={path} />
              <span className="shrink-0 font-medium">{nameOf(path)}</span>
              <span className="truncate text-(--c-858d9b)">{folderOf(path)}</span>
            </h3>
            {places
              .filter((place) => place.path === path)
              .map((place) => {
                const start = Math.max(0, Math.min(place.character - 60, place.text.search(/\S|$/)));
                const end = place.character + place.length;
                return (
                  <button key={`${place.line}:${place.character}`} type="button" onClick={() => onOpen(place)} className="flex w-full items-baseline gap-3 px-4 py-1 text-left font-mono text-[12px] text-(--c-aab1bd) hover:bg-(--c-252a34) focus:bg-(--c-252a34) focus:outline-none">
                    <span className="w-10 shrink-0 text-right tabular-nums text-(--c-626b7a)">{place.line + 1}</span>
                    <span className="truncate whitespace-pre">
                      {place.text.slice(start, place.character)}
                      <mark className="rounded-sm bg-amber-400/25 text-inherit">{place.text.slice(place.character, end)}</mark>
                      {place.text.slice(end, end + 200)}
                    </span>
                  </button>
                );
              })}
          </section>
        ))}
      </div>
    </Modal>
  );
}

interface RenameDialogProps {
  name: string;
  onRename: (next: string) => void;
  onClose: () => void;
}

export function RenameDialog({ name, onRename, onClose }: RenameDialogProps) {
  const [next, setNext] = useState(name);
  const valid = /^[\p{L}_$#][\p{L}\p{N}_$]*$/u.test(next) && next !== name;
  return (
    <Modal title="Rename Symbol" subtitle={`"${name}" is renamed wherever it is used in the project.`} onClose={onClose}>
      <form
        className="flex flex-col gap-4 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onRename(next);
        }}
      >
        <input autoFocus aria-label="New name" spellCheck={false} value={next} onChange={(event) => setNext(event.target.value)} onFocus={(event) => event.target.select()} className={`${inputClass} font-mono`} />
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={secondaryButtonClass}>Cancel</button>
          <button type="submit" disabled={!valid} className={primaryButtonClass}>Rename</button>
        </div>
      </form>
    </Modal>
  );
}

/** Code of a library, to read. */
export function SourceDialog({ source, position, onClose }: { source: LanguageSource; position: Position; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  useEffect(() => {
    let view: EditorView | null = null;
    let ended = false;
    void (async () => {
      const language = await languageOf(source.name).load?.().catch(() => null);
      if (ended || !hostRef.current) return;
      const state = EditorState.create({ doc: source.text, extensions: [lineNumbers(), EditorState.readOnly.of(true), codeThemeExtension(theme), language ?? []] });
      const at = offsetOf(state.doc, position);
      const line = state.doc.lineAt(at);
      view = new EditorView({ state: state.update({ selection: { anchor: line.to, head: line.from } }).state, parent: hostRef.current, scrollTo: EditorView.scrollIntoView(at, { y: 'center' }) });
      view.focus();
    })();
    return () => {
      ended = true;
      view?.destroy();
    };
  }, [source, position, theme]);
  return (
    <Modal title={source.name} subtitle="From a library: only to read" onClose={onClose} widthClass="max-w-[1000px]">
      <div ref={hostRef} className="h-[65vh]" />
    </Modal>
  );
}
