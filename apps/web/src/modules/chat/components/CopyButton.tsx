import { useEffect, useState } from 'react';

import { Check, Copy } from '../../../core/icons';

export default function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
      title={copied ? 'Copied' : label}
      aria-label={copied ? 'Copied' : label}
      className="rounded p-1 text-(--c-9ca3af) hover:bg-(--c-292e39) hover:text-white"
    >
      {copied ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
    </button>
  );
}
