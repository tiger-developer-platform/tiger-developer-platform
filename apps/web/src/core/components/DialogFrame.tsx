import type { ComponentProps } from 'react';

import Modal from './Modal';
import { useSettingsEmbedding } from './settingsEmbedding';

/**
 * A modal, or inside the Settings window a page with the same header, body
 * and footer (the window's own Escape and close handling apply there).
 */
export default function DialogFrame({ title, subtitle, icon, children, footer, ...modal }: ComponentProps<typeof Modal>) {
  const embedding = useSettingsEmbedding();
  if (!embedding) {
    return (
      <Modal title={title} subtitle={subtitle} icon={icon} footer={footer} {...modal}>
        {children}
      </Modal>
    );
  }
  return (
    <section aria-label={title} className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-(--c-2b303b) px-5 py-3">
        <h3 className="text-sm font-semibold text-(--c-e5e7eb)">{title}</h3>
        {subtitle && <p className="mt-0.5 text-xs text-(--c-858d9b)">{subtitle}</p>}
      </div>
      {/* The dialogs size their body for a modal; here it fills the page. */}
      <div className="min-h-0 flex-1 [&>div]:h-full">{children}</div>
      {footer && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-(--c-2b303b) px-5 py-3">
          {footer}
          <span className="order-first mr-auto text-[11px] text-(--c-626b7a)">Saved on its own, not with the window's Save.</span>
        </div>
      )}
    </section>
  );
}
