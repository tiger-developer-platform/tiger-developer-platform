import { MergeView } from '@codemirror/merge';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import Modal from '../../../core/components/Modal';
import { codeThemeExtension } from '../../../core/lib/codeTheme';
import { useTheme } from '../../../core/lib/theme';
import { projectsApi } from '../api';
import { documents } from '../lib/documents';
import { fromBase64, readFile } from '../lib/encoding';
import { languageOf } from '../lib/languages';
import { nameOf } from '../lib/paths';
import type { ProjectFileTab } from '../tabs';

/** The file on disk beside the text in the editor. */
export default function CompareDialog({ tab: { id, projectId, path }, onClose }: { tab: ProjectFileTab; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let view: MergeView | null = null;
    let ended = false;
    void (async () => {
      try {
        const [file, language] = await Promise.all([projectsApi.read(projectId, path), languageOf(path).load?.()]);
        const content = readFile(fromBase64(file.data));
        if (!content) throw new Error('The file on disk is not text anymore.');
        if (ended || !hostRef.current) return;
        const extensions: Extension = [lineNumbers(), EditorState.readOnly.of(true), EditorView.editable.of(false), codeThemeExtension(theme, () => ({ '&': { height: 'auto', backgroundColor: 'var(--c-111318)', color: 'var(--c-d5d8df)', fontSize: 'var(--app-editor-font-size, 13px)' } })), language ?? []];
        view = new MergeView({ a: { doc: content.text, extensions }, b: { doc: documents.textOf(id), extensions }, parent: hostRef.current, collapseUnchanged: { margin: 3, minSize: 6 } });
      } catch (failure) {
        if (!ended) setError(errorMessage(failure, 'The file could not be read.'));
      }
    })();
    return () => {
      ended = true;
      view?.destroy();
    };
  }, [id, projectId, path, theme]);

  return (
    <Modal title={nameOf(path)} subtitle="Left: the file on disk. Right: your text." onClose={onClose} widthClass="max-w-[1200px]">
      {error && <p className="p-5 text-xs text-red-300">{error}</p>}
      <div ref={hostRef} className="min-h-[200px]" />
    </Modal>
  );
}
