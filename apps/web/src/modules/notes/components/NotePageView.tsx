import type { NoteColor, NotePage, NotePageDetail, NotesTree } from '@tiger-developer-platform/contracts';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';

import { ApiError, errorMessage } from '../../../core/api/client';
import ContextMenu from '../../../core/components/ContextMenu';
import { AlertTriangle, Check, Download, History, Loader2, Star } from '../../../core/icons';
import { alertDialog, confirmDialog } from '../../../core/lib/dialogs';
import { notesApi } from '../api';
import { colorValue } from '../colors';
import { IMAGE_ACCEPT, imageFiles, uploadImage } from '../lib/assets';
import { exportHtml, exportMarkdown } from '../lib/exportPage';
import { noteExtensions } from '../lib/extensions';
import { openLink } from '../lib/links';
import { announce, creationOf, registerPage, takeDraft } from '../lib/openPages';
import { exportNotes } from '../lib/notesFile';
import { PageSaver, type SaveStatus } from '../lib/pageSaver';
import { pageLocation, pageTitle } from '../lib/tree';
import '../../../core/highlight.css';
import '../notes.css';
import NoteToolbar from './NoteToolbar';
import VersionsDialog from './VersionsDialog';

interface NotePageViewProps {
  pageId: string;
  tree: NotesTree | null;
  /** The page as saved now (title, task counts). */
  onSaved: (page: NotePage) => void;
  onFavorite: (page: NotePage) => void;
}

interface LoadedPage {
  detail: NotePageDetail;
  /** Changes of an earlier session that were not saved. */
  restored: boolean;
}

/** The page from the service, with the changes left unsaved when the window last closed. */
async function loadPage(pageId: string): Promise<LoadedPage> {
  await creationOf(pageId);
  const detail = await notesApi.page(pageId);
  const draft = takeDraft(pageId);
  if (!draft) return { detail, restored: false };
  const title = draft.title ?? detail.title;
  const content = draft.content ?? detail.content;
  if (title === detail.title && JSON.stringify(content) === JSON.stringify(detail.content)) return { detail, restored: false };
  // The page was changed after these changes were made: the user decides.
  if (draft.content && draft.revision !== detail.revision) {
    const restore = await confirmDialog({
      message: `"${pageTitle(title)}" has changes that were not saved when the app closed, and it was changed since.\n\nThe saved page is kept as a version if you restore them.`,
      confirmLabel: 'Restore my changes',
      cancelLabel: 'Discard them',
    });
    if (!restore) return { detail, restored: false };
  }
  return { detail: { ...detail, title, content }, restored: true };
}

/** Loads the page and shows its editor; loads it again when another window changed it. */
export default function NotePageView(props: NotePageViewProps) {
  const { pageId } = props;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ attempt: number; page: LoadedPage | null; error: string | null } | null>(null);
  const reload = useCallback(() => setAttempt((count) => count + 1), []);
  // One load per attempt: a second one (StrictMode) would find the draft already taken.
  const request = useRef<{ attempt: number; promise: Promise<LoadedPage> } | null>(null);

  useEffect(() => {
    let live = true;
    if (request.current?.attempt !== attempt) request.current = { attempt, promise: loadPage(pageId) };
    request.current.promise.then(
      (page) => live && setLoaded({ attempt, page, error: null }),
      (failure: unknown) => live && setLoaded({ attempt, page: null, error: errorMessage(failure, 'The page could not be loaded.') }),
    );
    return () => {
      live = false;
    };
  }, [pageId, attempt]);

  if (loaded?.page) return <PageEditor key={loaded.attempt} {...props} loaded={loaded.page} onReload={reload} />;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-xs text-(--c-737d8d)">
      {loaded?.error ? (
        <>
          {loaded.error}
          <button type="button" onClick={reload} className="underline hover:text-white">
            Try again
          </button>
        </>
      ) : (
        <Loader2 size={18} className="animate-spin" />
      )}
    </div>
  );
}

const dateText = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' });

function StatusText({ status }: { status: SaveStatus }) {
  if (status.state === 'error') {
    return (
      <span className="flex items-center gap-1 text-amber-300" title={status.error ?? undefined}>
        <AlertTriangle size={11} /> Not saved, trying again…
      </span>
    );
  }
  if (status.state === 'conflict') return <span className="text-amber-300">Not saved</span>;
  if (status.state === 'saved') {
    return (
      <span className="flex items-center gap-1">
        <Check size={11} /> Saved
      </span>
    );
  }
  return <span>Saving…</span>;
}

function PageEditor({ pageId, tree, loaded, onSaved, onFavorite, onReload }: NotePageViewProps & { loaded: LoadedPage; onReload: () => void }) {
  const { detail } = loaded;
  const [title, setTitle] = useState(detail.title);
  const [showVersions, setShowVersions] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [uploading, setUploading] = useState(0);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [saver] = useState(
    () =>
      new PageSaver({
        revision: detail.revision,
        save: (payload) => notesApi.savePage(pageId, payload),
        isConflict: (error) => error instanceof ApiError && error.status === 409,
      }),
  );
  useEffect(() => {
    saver.setOnSaved((page) => {
      onSaved(page);
      announce({ type: 'page', pageId, revision: page.revision });
    });
  });
  const status = useSyncExternalStore(saver.subscribe, saver.status);

  const { page, section, notebook } = pageLocation(tree, pageId);

  const editor = useEditor({
    extensions: noteExtensions,
    content: detail.content,
    editorProps: {
      attributes: { 'aria-label': 'Page content', class: 'note-content' },
      handlePaste: (_, event) => {
        const files = imageFiles(event.clipboardData);
        // Word and Excel add a picture of the text they copy: the text is wanted.
        if (!files.length || event.clipboardData?.getData('text/plain').trim()) return false;
        void insertImages(files);
        return true;
      },
      handleDrop: (view, event, _slice, moved) => {
        const files = moved ? [] : imageFiles(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        void insertImages(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        return true;
      },
      handleClick: (_, __, event) => {
        if (!(event.ctrlKey || event.metaKey)) return false;
        const link = (event.target as HTMLElement).closest('a');
        if (!link) return false;
        openLink(link.getAttribute('href'));
        return true;
      },
    },
    onUpdate: ({ editor: current }) => saver.changeContent(() => current.getJSON() as Record<string, unknown>),
  });

  const insertImages = async (files: File[], at?: number) => {
    setUploading((count) => count + files.length);
    try {
      for (const file of files) {
        const assetId = await uploadImage(file);
        const image = { type: 'noteImage', attrs: { assetId, alt: file.name } };
        if (at !== undefined) editor.chain().insertContentAt(Math.min(at, editor.state.doc.content.size), image).run();
        else editor.chain().focus().insertContent(image).run();
      }
    } catch (failure) {
      void alertDialog(errorMessage(failure, 'The image could not be added.'));
    } finally {
      setUploading((count) => count - files.length);
    }
  };

  // Registered while it is open; what is left is saved when it closes.
  useEffect(() => {
    const unregister = registerPage(pageId, { saver, reload: onReload });
    return () => {
      unregister();
      void saver.flush().then(() => saver.dispose());
    };
  }, [pageId, saver, onReload]);

  // Changes brought back from the last session are saved like new ones.
  useEffect(() => {
    if (!loaded.restored) return;
    if (detail.title.trim()) saver.changeTitle(detail.title);
    saver.changeContent(() => editor.getJSON() as Record<string, unknown>);
  }, [loaded, detail, saver, editor]);

  // A new page starts with its title.
  const isNew = !detail.title && detail.revision === 1;
  useEffect(() => {
    if (isNew) titleRef.current?.focus();
  }, [isNew]);

  // Renamed in the sidebar or in another window.
  const savedTitle = page?.title;
  const [seenTitle, setSeenTitle] = useState(savedTitle);
  if (savedTitle !== seenTitle) {
    setSeenTitle(savedTitle);
    if (savedTitle !== undefined && status.state === 'saved') setTitle(savedTitle);
  }

  const words = useEditorState({ editor, selector: ({ editor: current }) => current.storage.characterCount.words() });
  const color: NoteColor = section?.color ?? 'gray';
  const created = useMemo(() => dateText(detail.createdAt), [detail.createdAt]);

  const openMenu = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  const exportAs = (write: () => Promise<void>) => () => {
    write().catch((failure: unknown) => void alertDialog(errorMessage(failure, 'The page could not be exported.')));
  };
  const iconButton = 'rounded p-1.5 text-(--c-858d9b) hover:bg-(--c-292e39) hover:text-white';

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--c-111318)">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-(--c-292d36) px-4 text-[11.5px] text-(--c-737d8d)">
        <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colorValue(color) }} />
        <span className="min-w-0 flex-1 truncate">{notebook && section ? `${notebook.name} › ${section.name}` : ''}</span>
        {uploading > 0 && (
          <span className="flex items-center gap-1">
            <Loader2 size={11} className="animate-spin" /> Adding image…
          </span>
        )}
        <span role="status">
          <StatusText status={status} />
        </span>
        <button
          type="button"
          title={page?.favorite ? 'Remove from favorites' : 'Add to favorites'}
          aria-label="Favorite"
          aria-pressed={page?.favorite ?? false}
          disabled={!page}
          onClick={() => page && onFavorite(page)}
          className={iconButton}
        >
          <Star size={14} className={page?.favorite ? 'fill-amber-400 text-amber-400' : ''} />
        </button>
        <button type="button" title="Page versions" aria-label="Page versions" onClick={() => void saver.flush().then(() => setShowVersions(true))} className={iconButton}>
          <History size={14} />
        </button>
        <button type="button" title="Export the page" aria-label="Export the page" onClick={openMenu} className={iconButton}>
          <Download size={14} />
        </button>
      </div>

      {status.state === 'conflict' && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <AlertTriangle size={14} />
          <span className="flex-1">This page was changed in another window. Your changes here are not saved.</span>
          <button type="button" className="underline hover:text-white" onClick={() => void saver.overwrite(() => editor.getJSON() as Record<string, unknown>)}>
            Keep mine
          </button>
          <button
            type="button"
            className="underline hover:text-white"
            onClick={async () => {
              if (await confirmDialog({ message: 'Load the other version and discard your changes here?', confirmLabel: 'Load it', danger: true })) {
                saver.discard();
                onReload();
              }
            }}
          >
            Load the other version
          </button>
        </div>
      )}

      <NoteToolbar editor={editor} onPickImage={() => fileRef.current?.click()} />
      <input
        ref={fileRef}
        type="file"
        accept={IMAGE_ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          void insertImages([...(event.target.files ?? [])]);
          event.target.value = '';
        }}
      />

      <div
        className="min-h-0 flex-1 overflow-auto"
        // A click below the text continues it.
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          editor.commands.focus('end');
        }}
      >
        <div className="mx-auto max-w-[860px] px-10 pb-24 pt-8">
          <textarea
            ref={titleRef}
            rows={1}
            value={title}
            maxLength={500}
            placeholder="Untitled page"
            aria-label="Page title"
            onChange={(event) => {
              const next = event.target.value.replace(/\n/g, ' ');
              setTitle(next);
              saver.changeTitle(next);
            }}
            onKeyDown={(event) => {
              if ((event.key === 'Enter' && !event.nativeEvent.isComposing) || (event.key === 'ArrowDown' && event.currentTarget.selectionEnd === title.length)) {
                event.preventDefault();
                editor.commands.focus('start');
              }
            }}
            className="block w-full resize-none overflow-hidden bg-transparent text-[28px] font-semibold leading-tight text-(--c-f3f4f6) outline-none [field-sizing:content] placeholder:text-(--c-4b5563)"
          />
          <p className="mb-6 mt-2 border-b border-(--c-202530) pb-3 text-[11px] text-(--c-626b7a)">
            {created} · {words === 1 ? '1 word' : `${words.toLocaleString()} words`}
          </p>
          <EditorContent editor={editor} />
        </div>
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={[
            { label: 'Export as Markdown (.md)', onSelect: exportAs(() => exportMarkdown(title, editor)) },
            { label: 'Export as HTML (.html)', onSelect: exportAs(() => exportHtml(title, editor)) },
            { label: 'Export with Subpages (.tdpnotes)', onSelect: exportAs(() => exportNotes(pageTitle(title), { kind: 'page', id: pageId })) },
          ]}
          onClose={() => setMenu(null)}
        />
      )}
      {showVersions && (
        <VersionsDialog
          pageId={pageId}
          onClose={() => setShowVersions(false)}
          onRestore={(content) => {
            setShowVersions(false);
            editor.commands.setContent(content, { emitUpdate: true });
            // Saved as an overwrite, so the content replaced is always kept as a version.
            void saver.overwrite(() => editor.getJSON() as Record<string, unknown>);
          }}
        />
      )}
    </div>
  );
}
