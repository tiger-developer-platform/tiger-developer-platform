import type { AiChatAttachment, AiChatImage } from '@tiger-developer-platform/contracts';
import { useState } from 'react';

import Modal, { secondaryButtonClass } from '../../../core/components/Modal';
import { Database, FileCode2, FileText, Gauge, Globe, Image, Table2, X, type IconComponent } from '../../../core/icons';

const ICONS: Record<AiChatAttachment['kind'], IconComponent> = {
  query: Database,
  schema: Table2,
  request: Globe,
  load: Gauge,
  note: FileText,
  file: FileCode2,
  image: Image,
};

const sourceOf = ({ mime, data }: AiChatImage) => `data:${mime};base64,${data}`;

/** What is attached to a message; a click shows the exact text that is sent. */
export default function AttachmentChips({ attachments, onRemove }: { attachments: AiChatAttachment[]; onRemove?: (index: number) => void }) {
  const [shown, setShown] = useState<AiChatAttachment | null>(null);
  if (!attachments.length) return null;
  return (
    <>
      <ul aria-label="Attachments" className="flex flex-wrap gap-1.5">
        {attachments.map((item, index) => {
          const Icon = ICONS[item.kind] ?? Database;
          return (
            <li key={index} className="flex max-w-full items-center rounded-md border border-(--c-343a46) bg-(--c-1a1e27) text-[11px] text-(--c-c4c9d2)">
              <button type="button" onClick={() => setShown(item)} title="Show what is sent" className="flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 hover:text-white">
                {item.image ? <img src={sourceOf(item.image)} alt="" className="h-8 max-w-16 shrink-0 rounded-sm object-cover" /> : <Icon size={12} className="shrink-0 text-(--c-737d8d)" />}
                <span className="truncate">{item.title}</span>
              </button>
              {onRemove && (
                <button type="button" onClick={() => onRemove(index)} aria-label={`Remove ${item.title}`} className="pr-1.5 text-(--c-737d8d) hover:text-white">
                  <X size={11} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {shown && (
        <Modal
          title={shown.title}
          subtitle={shown.image ? 'This image is sent to the provider with the message.' : 'Exactly this text is sent to the provider with the message.'}
          widthClass="max-w-[760px]"
          onClose={() => setShown(null)}
          footer={
            <button type="button" onClick={() => setShown(null)} className={secondaryButtonClass}>
              Close
            </button>
          }
        >
          {shown.image ? (
            <img src={sourceOf(shown.image)} alt={shown.title} className="mx-auto max-h-[65vh] max-w-full p-4" />
          ) : (
            <pre tabIndex={0} className="max-h-[60vh] select-text overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-[11.5px] leading-relaxed text-(--c-d1d5db)">
              {shown.text}
            </pre>
          )}
        </Modal>
      )}
    </>
  );
}
