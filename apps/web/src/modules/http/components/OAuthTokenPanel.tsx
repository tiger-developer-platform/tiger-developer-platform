import type { HttpOAuthRequest, HttpOAuthTokenStatus } from '@tiger-developer-platform/contracts';
import { useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../../core/api/client';
import { Check, Copy, Key, Loader2 } from '../../../core/icons';
import { httpApi } from '../api';

interface OAuthTokenPanelProps {
  /** Owner and settings (variables filled in); null while the settings are incomplete. */
  request: HttpOAuthRequest | null;
  /** Why `request` is null, e.g. "Enter the token URL." */
  missing: string | null;
}

const buttonClass =
  'rounded-md border border-(--c-343a46) px-2.5 py-1 text-xs text-(--c-c4c9d2) hover:bg-(--c-252a34) disabled:cursor-default disabled:opacity-50';

function describe(status: HttpOAuthTokenStatus | null): string {
  if (!status) return 'Checking the token…';
  if (!status.hasToken) return 'No access token yet.';
  const parts = [`Access token ${status.preview ?? ''}`.trim()];
  if (status.expiresAt === null) parts.push('no expiry given');
  else {
    const minutes = Math.round((status.expiresAt - Date.now()) / 60_000);
    parts.push(minutes <= 0 ? 'expired' : minutes < 120 ? `expires in ${minutes} min` : `expires in ${Math.round(minutes / 60)} h`);
  }
  if (status.canRefresh) parts.push('renewed automatically');
  return parts.join(' · ');
}

/**
 * Token of an OAuth 2.0 auth: shows whether there is one and gets, refreshes
 * or clears it. The token itself stays in the local service.
 */
export default function OAuthTokenPanel({ request, missing }: OAuthTokenPanelProps) {
  const [status, setStatus] = useState<HttpOAuthTokenStatus | null>(null);
  const [busy, setBusy] = useState<'token' | 'refresh' | 'clear' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signIn, setSignIn] = useState<{
    flowId: string;
    url: string;
    blocked: boolean;
    /** Device code: the code to enter and the page to enter it on. */
    userCode?: string;
    verificationUri?: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const waitAbort = useRef<AbortController | null>(null);

  const key = request ? JSON.stringify(request) : '';
  useEffect(() => {
    if (!request) return;
    let current = true;
    const timer = window.setTimeout(() => {
      httpApi
        .oauthStatus(request)
        .then((next) => current && setStatus(next))
        .catch((reason: unknown) => current && setError(errorMessage(reason, 'The token status could not be read.')));
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
    // The key stands for the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A sign-in still waiting when the panel closes is cancelled.
  useEffect(
    () => () => {
      waitAbort.current?.abort();
    },
    [],
  );

  const run = async (kind: 'token' | 'refresh' | 'clear', action: () => Promise<HttpOAuthTokenStatus | null>) => {
    setBusy(kind);
    setError(null);
    try {
      const next = await action();
      if (next) setStatus(next);
    } catch (reason) {
      setError(errorMessage(reason, 'The token request failed.'));
    } finally {
      setBusy(null);
    }
  };

  const signsIn = request?.config.grantType === 'authorization_code' || request?.config.grantType === 'device_code';

  const copyCode = (code: string) => {
    void navigator.clipboard
      .writeText(code)
      .then(() => setCopied(true))
      .catch(() => undefined);
  };

  const getToken = async () => {
    if (!request) return;
    if (!signsIn) {
      await run('token', () => httpApi.oauthToken(request));
      return;
    }
    await run('token', async () => {
      const { flowId, authorizationUrl, userCode, verificationUri } = await httpApi.oauthAuthorize(request);
      // The desktop app opens http(s) links in the default browser.
      const opened = window.open(authorizationUrl, '_blank', 'noopener');
      setCopied(false);
      setSignIn({ flowId, url: authorizationUrl, blocked: opened === null && !window.desktopAPI, userCode, verificationUri });
      const abort = new AbortController();
      waitAbort.current = abort;
      try {
        return await httpApi.oauthWait(flowId, abort.signal);
      } catch (reason) {
        if (abort.signal.aborted) {
          void httpApi.oauthCancel(flowId).catch(() => undefined);
          return null;
        }
        throw reason;
      } finally {
        waitAbort.current = null;
        setSignIn(null);
      }
    });
  };


  return (
    <div className="space-y-2 rounded-md border border-(--c-252a33) bg-(--c-171b24) px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <Key size={13} className="shrink-0 text-(--c-858d9b)" />
        <span className="min-w-0 flex-1 text-xs text-(--c-aab1bd)" aria-live="polite">
          {request ? describe(status) : missing}
        </span>
        <button type="button" className={buttonClass} disabled={!request || busy !== null} onClick={() => void getToken()}>
          {busy === 'token' && <Loader2 size={11} className="mr-1 inline animate-spin" />}
          {signsIn ? 'Sign in and get token' : 'Get new access token'}
        </button>
        {status?.canRefresh && (
          <button
            type="button"
            className={buttonClass}
            disabled={!request || busy !== null}
            onClick={() => request && void run('refresh', () => httpApi.oauthRefresh(request))}
          >
            Refresh
          </button>
        )}
        {status?.hasToken && (
          <button
            type="button"
            className={buttonClass}
            disabled={!request || busy !== null}
            onClick={() =>
              request &&
              void run('clear', async () => {
                await httpApi.oauthClear(request.owner);
                return httpApi.oauthStatus(request);
              })
            }
          >
            Clear
          </button>
        )}
      </div>
      {signIn?.userCode && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-(--c-252a33) bg-(--c-10131a) px-3 py-2">
          <span className="text-xs text-(--c-aab1bd)">Enter this code on the sign-in page:</span>
          <span className="font-mono text-sm font-semibold tracking-wider text-(--c-e5e7eb)" aria-label="User code">
            {signIn.userCode}
          </span>
          <button
            type="button"
            className={buttonClass}
            onClick={() => signIn.userCode && copyCode(signIn.userCode)}
            aria-label="Copy the code"
          >
            {copied ? <Check size={11} className="mr-1 inline" /> : <Copy size={11} className="mr-1 inline" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          {signIn.verificationUri && (
            <span className="min-w-0 truncate font-mono text-[11px] text-(--c-858d9b)">{signIn.verificationUri}</span>
          )}
        </div>
      )}
      {signIn && (
        <p className="text-xs text-(--c-aab1bd)">
          {signIn.blocked
            ? 'The browser blocked the sign-in window. '
            : signIn.userCode
              ? 'Waiting for the approval; you can also approve on another device. '
              : 'Finish the sign-in in your browser. '}
          <a href={signIn.url} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline">
            Open the sign-in page
          </a>
          {' · '}
          <button type="button" className="text-blue-400 hover:underline" onClick={() => waitAbort.current?.abort()}>
            Cancel
          </button>
        </p>
      )}
      {error && <p className="text-xs text-red-400">{error}</p>}
    </div>
  );
}
