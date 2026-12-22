import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react';
import { useEffect, useState } from 'react';

import { assetUrl } from '../lib/assets';

/** An image of a page, loaded from the service. */
export default function NoteImageView({ node, selected }: NodeViewProps) {
  const assetId = String(node.attrs.assetId);
  const width = node.attrs.width as number | null;
  const [loaded, setLoaded] = useState<{ id: string; url: string | null } | null>(null);

  useEffect(() => {
    let live = true;
    assetUrl(assetId).then(
      (url) => live && setLoaded({ id: assetId, url }),
      () => live && setLoaded({ id: assetId, url: null }),
    );
    return () => {
      live = false;
    };
  }, [assetId]);

  const current = loaded?.id === assetId ? loaded : null;
  return (
    <NodeViewWrapper className="note-image" data-drag-handle>
      {current?.url ? (
        <img
          src={current.url}
          alt={String(node.attrs.alt ?? '')}
          style={width ? { width: `${width}%` } : undefined}
          className={selected ? 'outline-2 outline-offset-2 outline-blue-500' : ''}
        />
      ) : (
        <span className="flex h-24 items-center justify-center rounded-md border border-dashed border-(--c-343a46) text-xs text-(--c-737d8d)">
          {current ? 'The image could not be loaded.' : 'Loading image…'}
        </span>
      )}
    </NodeViewWrapper>
  );
}
