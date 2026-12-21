import type { HttpTlsProtocol } from '@tiger-developer-platform/contracts';

import { inputClass, labelClass } from '../../../core/components/Modal';
import { hintClass, NumberField, Segmented, Toggle } from '../../../core/components/settingsControls';
import { DEFAULT_REQUEST_OPTIONS, TLS_PROTOCOLS, type HttpVersion, type RequestOptions } from '@tiger-developer-platform/http-engine/request';

interface RequestSettingsProps {
  id: string;
  options: RequestOptions;
  onChange: (options: RequestOptions) => void;
  /** Shown under the certificate settings (which client certificate the URL uses). */
  certificateHint?: React.ReactNode;
}

const TLS_LABELS: Record<HttpTlsProtocol, string> = { TLSv1: 'TLS 1.0', 'TLSv1.1': 'TLS 1.1', 'TLSv1.2': 'TLS 1.2', 'TLSv1.3': 'TLS 1.3' };

const groupTitleClass = 'mb-1 text-[11px] font-semibold uppercase tracking-wide text-(--c-737d8d)';

/** The Settings tab of a request: connection, redirects, URL and TLS. */
export default function RequestSettings({ id, options, onChange, certificateHint }: RequestSettingsProps) {
  const set = (changes: Partial<RequestOptions>) => onChange({ ...options, ...changes });
  const changed = (Object.keys(DEFAULT_REQUEST_OPTIONS) as Array<keyof RequestOptions>).some(
    (key) => JSON.stringify(options[key]) !== JSON.stringify(DEFAULT_REQUEST_OPTIONS[key]),
  );
  const enabled = TLS_PROTOCOLS.filter((protocol) => !options.tlsDisabledProtocols.includes(protocol));
  const oldTls = enabled.includes('TLSv1') || enabled.includes('TLSv1.1');

  return (
    <div className="max-w-[600px] space-y-5 p-4">
      <section>
        <h3 className={groupTitleClass}>Connection</h3>
        <div className="space-y-3">
          <div>
            <span className={labelClass}>HTTP version</span>
            <Segmented<HttpVersion>
              label="HTTP version"
              compact
              value={options.httpVersion}
              options={[
                ['http1', 'HTTP/1.1'],
                ['auto', 'Auto (HTTP/2 when available)'],
              ]}
              onChange={(httpVersion) => set({ httpVersion })}
            />
            <p className={hintClass}>Auto offers HTTP/2 during the TLS handshake and uses HTTP/1.1 when the server has no HTTP/2 or the address is http://.</p>
          </div>
          <div>
            <label className={labelClass} htmlFor={`${id}-timeout`}>
              Request timeout
            </label>
            <NumberField id={`${id}-timeout`} value={options.timeoutSeconds} onChange={(timeoutSeconds) => set({ timeoutSeconds })} min={1} max={600} suffix="seconds" />
          </div>
        </div>
      </section>

      <section>
        <h3 className={groupTitleClass}>Redirects</h3>
        <Toggle
          label="Follow redirects"
          hint="When off, a 3xx response is shown as it is."
          checked={options.followRedirects}
          onChange={(followRedirects) => set({ followRedirects })}
        />
        <div className={options.followRedirects ? 'space-y-1' : 'pointer-events-none space-y-1 opacity-50'} aria-disabled={!options.followRedirects}>
          <div className="flex items-center justify-between gap-4 py-1">
            <label htmlFor={`${id}-redirects`}>
              <span className="block text-sm text-(--c-d5d8df)">Maximum number of redirects</span>
              <span className="mt-0.5 block text-[11px] text-(--c-737d8d)">The request fails when a server redirects more often than this.</span>
            </label>
            <NumberField id={`${id}-redirects`} value={options.maxRedirects} onChange={(maxRedirects) => set({ maxRedirects })} min={0} max={100} className="w-20" />
          </div>
          <Toggle
            label="Follow original HTTP method"
            hint="Keep the method and body on 301, 302 and 303 redirects instead of switching to GET (307 and 308 always keep them)."
            checked={options.followOriginalMethod}
            onChange={(followOriginalMethod) => set({ followOriginalMethod })}
          />
          <Toggle
            label="Follow Authorization header"
            hint="Keep the Authorization header when a redirect goes to another host. Off, it is dropped so that credentials do not leak."
            checked={options.followAuthorizationHeader}
            onChange={(followAuthorizationHeader) => set({ followAuthorizationHeader })}
          />
        </div>
      </section>

      <section>
        <h3 className={groupTitleClass}>URL</h3>
        <Toggle
          label="Encode URL automatically"
          hint="Percent-encode characters servers often reject, such as { } | ^ and `, in the path and query. Spaces and non-ASCII characters are always encoded."
          checked={options.encodeUrl}
          onChange={(encodeUrl) => set({ encodeUrl })}
        />
      </section>

      <section>
        <h3 className={groupTitleClass}>TLS / SSL</h3>
        <Toggle
          label="Accept any certificate"
          hint="Skips TLS certificate checks, for self-signed or local certificates. Use it only for servers you trust."
          checked={options.insecure}
          onChange={(insecure) => set({ insecure })}
        />
        {certificateHint}
        <div className="mt-3">
          <span className={labelClass}>TLS versions used in the handshake</span>
          <div className="flex flex-wrap gap-x-4 gap-y-1.5" role="group" aria-label="TLS versions used in the handshake">
            {TLS_PROTOCOLS.map((protocol) => {
              const on = enabled.includes(protocol);
              return (
                <label key={protocol} className="flex cursor-pointer items-center gap-1.5 text-sm text-(--c-d5d8df)">
                  <input
                    type="checkbox"
                    checked={on}
                    // At least one version stays on.
                    disabled={on && enabled.length === 1}
                    onChange={(event) =>
                      set({
                        tlsDisabledProtocols: event.target.checked
                          ? options.tlsDisabledProtocols.filter((item) => item !== protocol)
                          : TLS_PROTOCOLS.filter((item) => item === protocol || options.tlsDisabledProtocols.includes(item)),
                      })
                    }
                    className="accent-blue-500"
                  />
                  {TLS_LABELS[protocol]}
                </label>
              );
            })}
          </div>
          <p className={hintClass}>
            {oldTls
              ? 'TLS 1.0 and 1.1 are outdated and insecure; they are allowed here only for old servers that need them.'
              : 'Clear a version to keep it out of the handshake. TLS 1.0 and 1.1 are off unless an old server needs them.'}
          </p>
        </div>
        <div className="mt-3">
          <label className={labelClass} htmlFor={`${id}-ciphers`}>
            Cipher suites
          </label>
          <textarea
            id={`${id}-ciphers`}
            rows={3}
            spellCheck={false}
            value={options.ciphers.join('\n')}
            onChange={(event) => set({ ciphers: event.target.value.split(/[\n,:]+/).map((cipher) => cipher.trim()).filter(Boolean) })}
            placeholder={'Default suites\ne.g. ECDHE-RSA-AES128-GCM-SHA256\nTLS_AES_256_GCM_SHA384'}
            className={`${inputClass} resize-y font-mono text-xs`}
          />
          <p className={hintClass}>OpenSSL names, one per line, in order of preference. Empty: the defaults. A server that supports none of them fails the handshake.</p>
        </div>
      </section>

      {changed && (
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_REQUEST_OPTIONS })}
          className="text-xs text-blue-400 hover:text-blue-300 hover:underline"
        >
          Restore default settings
        </button>
      )}
    </div>
  );
}
