import { useEffect, useState } from 'react';
import type { HttpClientCertificate } from '@tiger-developer-platform/contracts';

import { ShieldCheck } from '../../../core/icons';
import { httpApi } from '../api';

interface CertificateHintProps {
  /** The request URL with variables filled in. */
  url: string;
  onManage: () => void;
}

/** Says which client certificate an https request would present, if any. */
export default function CertificateHint({ url, onManage }: CertificateHintProps) {
  const https = /^https:\/\//i.test(url.trim());
  const [match, setMatch] = useState<{ url: string; certificate: HttpClientCertificate | null } | null>(null);

  useEffect(() => {
    if (!https) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void httpApi
        .certificateFor(url.trim())
        .then((result) => {
          if (!cancelled) setMatch({ url, certificate: result.certificate });
        })
        .catch(() => {
          if (!cancelled) setMatch({ url, certificate: null });
        });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [url, https]);

  const certificate = https && match?.url === url ? match.certificate : null;
  return (
    <div className="flex items-start gap-2 rounded-md border border-(--c-2b303b) bg-(--c-171b24) px-3 py-2 text-xs">
      <ShieldCheck size={14} className={`mt-px shrink-0 ${certificate ? 'text-emerald-400' : 'text-(--c-626b7a)'}`} />
      <span className="min-w-0 flex-1 text-(--c-9ca3af)">
        {certificate ? (
          <>
            Client certificate <span className="font-mono text-(--c-d5d8df)">{certificate.subject ?? certificate.host}</span> is
            sent if the server asks for one (set up for{' '}
            <span className="font-mono">
              {certificate.host}
              {certificate.port !== null && `:${certificate.port}`}
            </span>
            ).
          </>
        ) : https ? (
          'No client certificate is set up for this host.'
        ) : (
          'Client certificates are used only for https requests.'
        )}
      </span>
      <button type="button" onClick={onManage} className="shrink-0 text-blue-400 hover:text-blue-300">
        Certificates…
      </button>
    </div>
  );
}
