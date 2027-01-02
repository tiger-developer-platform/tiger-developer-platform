import { nextDiagnostic } from '@codemirror/lint';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react';

import { errorMessage } from '../../../core/api/client';
import ContextMenu from '../../../core/components/ContextMenu';
import { AlertTriangle, Loader2 } from '../../../core/icons';
import { alertDialog } from '../../../core/lib/dialogs';
import type { MenuEntry } from '../../../core/lib/menu';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { useTheme } from '../../../core/lib/theme';
import { documents } from '../lib/documents';
import { ENCODINGS } from '../lib/encoding';
import { languageOf } from '../lib/languages';
import { languageServers, type LanguageStatus } from '../lib/languageServers';
import type { ProjectFileTab } from '../tabs';
import CompareDialog from './CompareDialog';

interface FileViewProps {
  tab: ProjectFileTab;
  projectName: string;
  visible: boolean;
  onSave: (overwrite: boolean) => void;
  onLocate: () => void;
  /** Lets a language server read the project. */
  onTrust: () => void;
  menuOf: (view: EditorView, compare: () => void) => MenuEntry[];
}

const barButton = 'shrink-0 rounded border border-(--c-343a46) px-2 py-0.5 text-[11px] hover:bg-(--c-252a34) hover:text-white';
const footButton = 'shrink-0 rounded px-1.5 py-0.5 hover:bg-(--c-252a34) hover:text-white';

const count = (number: number, noun: string) => `${number} ${noun}${number === 1 ? '' : 's'}`;

const Centered = ({ children }: { children: ReactNode }) => <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs text-(--c-858d9b)">{children}</div>;

/** What the language server says at the bottom, next to the language. */
function languageText({ state, activity }: LanguageStatus): string | null {
  if (state === 'starting') return 'Starting';
  if (state === 'failed') return 'Failed';
  return state === 'ready' ? activity : null;
}

/** Projects for which the user does not want to be asked again. */
const ASKED_KEY = 'tiger.projects.notTrusted';

/** A file of a project in the editor. */
export default function FileView({ tab, projectName, visible, onSave, onLocate, onTrust, menuOf }: FileViewProps) {
  const { id, projectId, path } = tab;
  const status = useSyncExternalStore(documents.subscribe, () => documents.statusOf(id));
  const server = useSyncExternalStore(languageServers.subscribe, () => languageServers.statusOf(id));
  const [refused, setRefused] = useState(() => readStorage<string[]>(ASKED_KEY, []).includes(projectId));
  const theme = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const [comparing, setComparing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[] } | null>(null);
  const draft = useRef(tab.draft);
  useEffect(() => {
    draft.current = tab.draft;
  });

  // Not before it is shown: many tabs may come back at the start.
  useEffect(() => {
    if (visible) documents.open({ id, projectId, path, draft: draft.current });
  }, [visible, id, projectId, path]);
  useEffect(() => documents.setTheme(theme), [theme]);

  const ready = status.state === 'text';
  useEffect(() => {
    const view = documents.viewOf(id);
    if (!ready || !visible || !view || !hostRef.current) return;
    if (view.dom.parentElement !== hostRef.current) hostRef.current.replaceChildren(view.dom);
    documents.shown(id);
  }, [id, path, projectId, ready, visible]);

  const showMenu = (button: HTMLElement, items: MenuEntry[]) => {
    const { left, top } = button.getBoundingClientRect();
    setMenu({ x: left, y: top - items.length * 30 - 12, items });
  };
  const showTextMenu = (event: MouseEvent) => {
    const view = documents.viewOf(id);
    // Not in the search box, which has the menu of any text field.
    if (!view || !view.scrollDOM.contains(event.target as Node)) return;
    event.preventDefault();
    const at = view.posAtCoords({ x: event.clientX, y: event.clientY });
    if (at !== null && !view.state.selection.ranges.some((range) => !range.empty && range.from <= at && at <= range.to)) view.dispatch({ selection: EditorSelection.cursor(at) });
    view.focus();
    setMenu({ x: event.clientX, y: event.clientY, items: menuOf(view, () => setComparing(true)) });
  };
  const refuse = () => {
    writeStorage(ASKED_KEY, [...new Set([...readStorage<string[]>(ASKED_KEY, []), projectId])]);
    setRefused(true);
  };
  const showProblem = () => {
    const view = documents.viewOf(id);
    if (!view) return;
    view.focus();
    nextDiagnostic(view);
  };
  const serverMenu = (): MenuEntry[] => {
    const { state, error } = server;
    if (state === 'untrusted') return [{ label: 'Trust the Project, for Completion and Errors', onSelect: onTrust }];
    if (state === 'off') return [{ label: 'Turn On Completion and Errors', onSelect: () => languageServers.setEnabled(true) }];
    return [
      ...(error ? [{ label: 'Show What Went Wrong…', onSelect: () => void alertDialog(error) }] : []),
      { label: 'Restart the Language Server', onSelect: () => void languageServers.restart(id).catch((failure: unknown) => void alertDialog(errorMessage(failure, 'It could not be restarted.'))) },
      { label: 'Turn Off Completion and Errors', onSelect: () => languageServers.setEnabled(false) },
    ];
  };
  const revert = () => documents.revert(id).catch((error: unknown) => void alertDialog(errorMessage(error, 'The file could not be read.')));

  if (status.state === 'loading') return <Centered><Loader2 size={18} className="animate-spin" /></Centered>;
  if (status.state === 'error') {
    return (
      <Centered>
        <p className="max-w-md whitespace-pre-wrap break-words">{status.error}</p>
        <button type="button" onClick={() => documents.open({ id, projectId, path, draft: draft.current })} className={barButton}>Try Again</button>
      </Centered>
    );
  }
  if (status.state === 'image') {
    return (
      <div className="flex h-full items-center justify-center overflow-auto bg-(--c-111318) p-6">
        <img src={status.image} alt={path} className="max-h-full max-w-full object-contain" />
      </div>
    );
  }

  const indent = status.indent === '\t' ? 'Tabs' : `Spaces: ${status.indent.length}`;
  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318)">
      {status.disk !== 'same' && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--c-292d36) bg-amber-500/10 px-3 py-1.5 text-xs text-(--c-d5d8df)">
          <AlertTriangle size={13} className="shrink-0 text-amber-400" />
          {status.disk === 'deleted' ? (
            <>
              <span className="min-w-0 flex-1">This file is not there anymore. Save it to create it again.</span>
              <button type="button" onClick={() => onSave(false)} className={barButton}>Save</button>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1">Another program has changed this file, and you have changes that are not saved.</span>
              <button type="button" onClick={() => setComparing(true)} className={barButton}>Compare</button>
              <button type="button" onClick={() => void revert()} className={barButton}>Use the File on Disk</button>
              <button type="button" onClick={() => onSave(true)} className={barButton}>Overwrite It with Mine</button>
            </>
          )}
        </div>
      )}
      {server.state === 'untrusted' && !refused && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--c-292d36) bg-blue-500/10 px-3 py-1.5 text-xs text-(--c-d5d8df)">
          <span className="min-w-[280px] flex-1">Do you trust this project? {server.type?.trust}</span>
          <button type="button" onClick={onTrust} className={barButton}>Trust the Project</button>
          <button type="button" onClick={refuse} className={barButton}>Not Now</button>
        </div>
      )}
      <div ref={hostRef} onContextMenu={showTextMenu} className="min-h-0 flex-1 overflow-hidden" />
      <div className="flex h-6 shrink-0 items-center gap-1 border-t border-(--c-292d36) bg-(--c-171a21) px-2 text-[11px] text-(--c-858d9b)">
        <button type="button" onClick={onLocate} title="Show in the tree" className="min-w-0 flex-1 truncate rounded px-1 text-left hover:text-white">
          {projectName} › {path.replaceAll('/', ' › ')}
        </button>
        {status.saving && <Loader2 size={11} className="shrink-0 animate-spin" />}
        <span className="shrink-0 px-1.5 tabular-nums">
          Ln {status.line}, Col {status.column}
          {status.selected > 0 && ` (${status.selected} selected)`}
        </span>
        <span className="shrink-0 px-1.5">{indent}</span>
        <button type="button" title="Encoding the file is saved in" className={footButton} onClick={(event) => showMenu(event.currentTarget, ENCODINGS.map((encoding) => ({ label: `Save as ${encoding}`, checked: encoding === status.encoding, onSelect: () => documents.setFormat(id, { encoding }) })))}>
          {status.encoding}
        </button>
        <button type="button" title="Line endings the file is saved with" className={footButton} onClick={(event) => showMenu(event.currentTarget, (['LF', 'CRLF'] as const).map((lineEnding) => ({ label: lineEnding === 'LF' ? 'LF (macOS, Linux)' : 'CRLF (Windows)', checked: lineEnding === status.lineEnding, onSelect: () => documents.setFormat(id, { lineEnding }) })))}>
          {status.lineEnding}
        </button>
        {(server.errors > 0 || server.warnings > 0) && (
          <button type="button" title="Go to the next one (F8)" className={footButton} onClick={showProblem}>
            {server.errors > 0 && <span className="text-red-400">{count(server.errors, 'error')}</span>}
            {server.errors > 0 && server.warnings > 0 && ', '}
            {server.warnings > 0 && <span className="text-amber-400">{count(server.warnings, 'warning')}</span>}
          </button>
        )}
        {server.type ? (
          <button type="button" title={server.error ?? server.activity ?? `Completion and errors: ${server.type.name}`} className={`${footButton} flex items-center gap-1.5`} onClick={(event) => showMenu(event.currentTarget, serverMenu())}>
            {(server.state === 'starting' || (server.state === 'ready' && server.activity)) && <Loader2 size={11} className="animate-spin" />}
            {server.state === 'failed' && <AlertTriangle size={11} className="text-amber-400" />}
            {languageOf(path).label}
            {languageText(server) && <span className="max-w-[260px] truncate">· {languageText(server)}</span>}
          </button>
        ) : (
          <span className="shrink-0 px-1.5">{languageOf(path).label}</span>
        )}
      </div>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {comparing && <CompareDialog tab={tab} onClose={() => setComparing(false)} />}
    </div>
  );
}
