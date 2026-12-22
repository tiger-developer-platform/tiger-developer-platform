import type { NoteVersion, NoteVersionDetail } from '@tiger-developer-platform/contracts';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { History } from '../../../core/icons';
import { notesApi } from '../api';
import { noteExtensions } from '../lib/extensions';

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function Preview({ version }: { version: NoteVersionDetail }) {
  const editor = useEditor({ extensions: noteExtensions, content: version.content, editable: false });
  return <EditorContent editor={editor} className="note-content" />;
}

interface VersionsDialogProps {
  pageId: string;
  onRestore: (content: Record<string, unknown>) => void;
  onClose: () => void;
}

/** Earlier contents of a page, to look at and bring back. */
export default function VersionsDialog({ pageId, onRestore, onClose }: VersionsDialogProps) {
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [shown, setShown] = useState<NoteVersionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    notesApi.versions(pageId).then(
      (loaded) => {
        if (!live) return;
        setVersions(loaded);
        setSelected(loaded[0]?.id ?? null);
      },
      (failure: unknown) => live && setError(errorMessage(failure, 'The versions could not be loaded.')),
    );
    return () => {
      live = false;
    };
  }, [pageId]);

  useEffect(() => {
    if (selected === null) return;
    let live = true;
    notesApi.version(pageId, selected).then(
      (detail) => live && setShown(detail),
      (failure: unknown) => live && setError(errorMessage(failure, 'The version could not be loaded.')),
    );
    return () => {
      live = false;
    };
  }, [pageId, selected]);

  const current = shown?.id === selected ? shown : null;
  return (
    <Modal
      title="Page versions"
      subtitle="Kept every ten minutes while a page is edited; the latest 50."
      icon={<History size={17} />}
      widthClass="max-w-[920px]"
      onClose={onClose}
      footer={
        <>
          <button type="button" className={secondaryButtonClass} onClick={onClose}>
            Close
          </button>
          <button
            type="button"
            className={primaryButtonClass}
            disabled={!current}
            title="The current content is kept as a version"
            onClick={() => {
              if (current) onRestore(current.content);
            }}
          >
            Restore this version
          </button>
        </>
      }
    >
      <div className="flex h-[56vh]">
        <ul aria-label="Versions" className="w-52 shrink-0 overflow-auto border-r border-(--c-2b303b) py-2">
          {versions?.map((version) => (
            <li key={version.id}>
              <button
                type="button"
                aria-current={version.id === selected}
                onClick={() => setSelected(version.id)}
                className={`w-full px-4 py-2 text-left text-xs ${version.id === selected ? 'bg-blue-500/15 text-white' : 'text-(--c-aab1bd) hover:bg-(--c-202530)'}`}
              >
                {when(version.createdAt)}
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1 overflow-auto px-6 py-4">
          {error ? (
            <p className="text-xs text-red-300">{error}</p>
          ) : versions?.length === 0 ? (
            <p className="text-xs text-(--c-737d8d)">This page has no earlier versions yet.</p>
          ) : (
            current && <Preview key={current.id} version={current} />
          )}
        </div>
      </div>
    </Modal>
  );
}
