export type CertificateView = 'client' | 'ca' | 'proxy';

interface CertificateViewsProps {
  view: CertificateView;
  onView: (view: CertificateView) => void;
}

/** Switches the connections dialog between client certificates, trusted CAs and the proxy. */
export default function CertificateViews({ view, onView }: CertificateViewsProps) {
  const item = (value: CertificateView, label: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={view === value}
      onClick={() => view !== value && onView(value)}
      className={`flex-1 rounded px-2 py-1 text-xs ${view === value ? 'bg-(--c-2b303b) text-white' : 'text-(--c-858d9b) hover:text-white'}`}
    >
      {label}
    </button>
  );
  return (
    <div role="tablist" aria-label="Connection settings" className="mb-2 flex gap-1 rounded-md border border-(--c-2b303b) p-0.5">
      {item('client', 'Client')}
      {item('ca', 'Trusted CAs')}
      {item('proxy', 'Proxy')}
    </div>
  );
}
