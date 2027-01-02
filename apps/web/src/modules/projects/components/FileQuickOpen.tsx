import type { Project } from '@tiger-developer-platform/contracts';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';

import { Loader2, Search } from '../../../core/icons';
import { highlightParts } from '../../../core/lib/fuzzy';
import { projectsApi } from '../api';
import { parseFileQuery, searchFiles, type SearchedFile } from '../lib/fileSearch';
import { folderOf, nameOf } from '../lib/paths';
import { keyOf, type TreeItem } from '../useProjects';
import { FileIcon } from './ui';

interface FileQuickOpenProps {
  projects: Project[];
  /** Its files come first. */
  projectId: string | null;
  recent: string[];
  onOpen: (file: TreeItem, line: number | null) => void;
  /** ">" was typed. */
  onCommands: (query: string) => void;
  onClose: () => void;
}

/** Files of the last time, shown until they are read again. */
const known = new Map<string, { files: SearchedFile[]; truncated: boolean }>();

const Marked = ({ text, positions }: { text: string; positions: number[] }) =>
  highlightParts(text, positions).map((part, index) => (part.match ? <mark key={index} className="bg-transparent font-semibold text-blue-400">{part.text}</mark> : <span key={index}>{part.text}</span>));

/** Finds a file of any project by its name. */
export default function FileQuickOpen({ projects, projectId, recent, onOpen, onCommands, onClose }: FileQuickOpenProps) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [pending, setPending] = useState(projects.length);
  const listRef = useRef<HTMLUListElement>(null);
  const [there] = useState(() => projects.filter(({ missing }) => !missing));
  const [files, setFiles] = useState(() => there.flatMap(({ id }) => known.get(id)?.files ?? []));
  const names = new Map(projects.map(({ id, name }) => [id, name]));

  useEffect(() => {
    let ended = false;
    for (const { id } of there) {
      void projectsApi.files(id).then(
        (list) => known.set(id, { files: list.files.map((path) => ({ projectId: id, path })), truncated: list.truncated }),
        () => undefined,
      ).then(() => {
        if (ended) return;
        setPending((count) => count - 1);
        setFiles(there.flatMap((project) => known.get(project.id)?.files ?? []));
      });
    }
    return () => {
      ended = true;
    };
  }, [there]);

  const searched = useDeferredValue(query);
  const { text, line } = parseFileQuery(searched);
  const results = useMemo(() => searchFiles(files, parseFileQuery(searched).text, { recent, projectId }), [files, searched, recent, projectId]);
  const index = Math.min(selected, Math.max(0, results.length - 1));
  useEffect(() => {
    listRef.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const loading = pending > 0 && there.length > 0;
  const truncated = there.some(({ id }) => known.get(id)?.truncated);
  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/40 px-4 pt-[10vh]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Go to file" className="flex h-fit max-h-[70vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-(--c-343a46) bg-(--c-1a1e27) shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-(--c-2b303b) px-4">
          <Search size={15} className="shrink-0 text-(--c-858d9b)" />
          <input
            autoFocus
            value={query}
            spellCheck={false}
            placeholder="File name, or name:line (> for commands)"
            aria-label="File name"
            onChange={(event) => {
              const { value } = event.target;
              if (value.startsWith('>')) onCommands(value);
              setQuery(value);
              setSelected(0);
            }}
            onKeyDown={(event) => {
              const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 10, PageUp: -10 }[event.key];
              if (step) setSelected(Math.abs(step) === 1 ? (index + step + results.length) % Math.max(1, results.length) : Math.max(0, Math.min(results.length - 1, index + step)));
              else if (event.key === 'Enter') {
                // What was typed, also when the list is one step behind it.
                const typed = parseFileQuery(query);
                const file = typed.text === text ? results[index] : searchFiles(files, typed.text, { recent, projectId, limit: 1 })[0];
                if (file) onOpen({ projectId: file.projectId, path: file.path }, typed.line);
              } else if (event.key === 'Escape') onClose();
              else return;
              event.preventDefault();
              event.stopPropagation();
            }}
            className="h-11 min-w-0 flex-1 bg-transparent text-sm text-(--c-e5e7eb) outline-none placeholder:text-(--c-626b7a)"
          />
          {loading && <Loader2 size={14} className="shrink-0 animate-spin text-(--c-737d8d)" />}
        </div>
        <ul ref={listRef} role="listbox" aria-label="Files" className="min-h-0 overflow-y-auto p-1.5">
          {results.map((file, position) => {
            const folder = folderOf(file.path);
            return (
              <li key={keyOf(file)} role="option" aria-selected={position === index}>
                <button type="button" tabIndex={-1} onClick={() => onOpen({ projectId: file.projectId, path: file.path }, line)} className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${position === index ? 'bg-(--c-2b303b)' : 'hover:bg-(--c-202530)'}`}>
                  <FileIcon path={file.path} />
                  <span className="shrink-0 text-(--c-e5e7eb)"><Marked text={nameOf(file.path)} positions={file.namePositions} /></span>
                  <span className="min-w-0 flex-1 truncate text-[11px] text-(--c-737d8d)"><Marked text={folder} positions={file.folderPositions} /></span>
                  <span className="shrink-0 text-[10.5px] text-(--c-626b7a)">{names.get(file.projectId)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        {results.length === 0 && <p className="px-4 pb-4 pt-1 text-xs text-(--c-737d8d)">{there.length === 0 ? 'Add a project first.' : loading ? 'Reading the files…' : text ? 'No file was found. Files that Git ignores are not searched.' : 'Type a part of the name.'}</p>}
        {truncated && <p className="border-t border-(--c-2b303b) px-4 py-2 text-[11px] text-(--c-737d8d)">A project has too many files: only the first 50,000 are searched.</p>}
      </div>
    </div>
  );
}
