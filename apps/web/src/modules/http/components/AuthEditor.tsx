import type { HttpOAuthRequest } from '@tiger-developer-platform/contracts';
import type { ReactNode } from 'react';

import { inputClass, labelClass } from '../../../core/components/Modal';
import { Segmented, Toggle } from '../../../core/components/settingsControls';
import {
  applyVariables,
  createRequest,
  DEFAULT_REDIRECT_URI,
  GRANT_LABELS,
  oauthConfig,
  type AuthType,
  type OAuthGrant,
  type RequestAuth,
  type Variables,
} from '@tiger-developer-platform/http-engine/request';
import OAuthTokenPanel from './OAuthTokenPanel';

/** Where an OAuth token belongs ("node-<id>", "col-<id>", "tab-<id>") and the variables to fill in. */
export interface OAuthContext {
  owner: string;
  variables: Variables;
  insecure?: boolean;
}

interface AuthEditorProps {
  /** Prefix of the field ids (unique on the page). */
  id: string;
  auth: RequestAuth;
  onChange: (auth: RequestAuth) => void;
  /** Label of the "inherit" choice; leave out where there is nothing to inherit from. */
  inheritLabel?: string;
  /** Shown when "inherit" is chosen (what is inherited, and from where). */
  inherited?: ReactNode;
  note?: ReactNode;
  /** Lets OAuth 2.0 get tokens; without it only the settings are shown. */
  oauth?: OAuthContext;
}

/** The token request for the panel, or why it cannot be made yet. */
function oauthRequest(auth: RequestAuth, context: OAuthContext): { request: HttpOAuthRequest | null; missing: string | null } {
  const resolved = applyVariables(createRequest({ auth }), context.variables).auth;
  const missing =
    resolved.grantType === 'authorization_code' && !resolved.authUrl.trim()
      ? 'Enter the authorization URL.'
      : resolved.grantType === 'device_code' && !resolved.authUrl.trim()
        ? 'Enter the device authorization URL.'
        : !resolved.tokenUrl.trim()
        ? 'Enter the token URL.'
        : !resolved.clientId.trim()
          ? 'Enter the client ID.'
          : null;
  return missing
    ? { request: null, missing }
    : { request: { owner: context.owner, config: oauthConfig(resolved, context.insecure) }, missing: null };
}

/** Auth settings of a request, folder or collection: none, inherit, Bearer token, Basic auth or API key. */
export default function AuthEditor({ id, auth, onChange, inheritLabel, inherited, note, oauth }: AuthEditorProps) {
  const options: Array<[AuthType, string]> = [
    ...(inheritLabel ? ([['inherit', inheritLabel]] as Array<[AuthType, string]>) : []),
    ['none', 'None'],
    ['bearer', 'Bearer token'],
    ['basic', 'Basic auth'],
    ['apikey', 'API key'],
    ['oauth2', 'OAuth 2.0'],
  ];
  const field = (key: 'authUrl' | 'tokenUrl' | 'clientId' | 'clientSecret' | 'scope' | 'redirectUri' | 'username' | 'password', label: string, options: { secret?: boolean; placeholder?: string; mono?: boolean } = {}) => (
    <div>
      <label className={labelClass} htmlFor={`${id}-${key}`}>
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        type={options.secret ? 'password' : 'text'}
        value={auth[key]}
        placeholder={options.placeholder}
        spellCheck={false}
        onChange={(event) => onChange({ ...auth, [key]: event.target.value })}
        className={`${inputClass} ${options.mono === false ? '' : 'font-mono'}`}
      />
    </div>
  );

  return (
    <div className="space-y-4">
      <div>
        <span className={labelClass}>Type</span>
        <Segmented<AuthType>
          label="Authorization type"
          compact
          value={auth.type === 'inherit' && !inheritLabel ? 'none' : auth.type}
          onChange={(type) => onChange({ ...auth, type })}
          options={options}
        />
      </div>
      {auth.type === 'inherit' && inheritLabel && inherited}
      {auth.type === 'bearer' && (
        <div>
          <label className={labelClass} htmlFor={`${id}-token`}>
            Token
          </label>
          <input
            id={`${id}-token`}
            value={auth.token}
            spellCheck={false}
            onChange={(event) => onChange({ ...auth, token: event.target.value })}
            className={`${inputClass} font-mono`}
          />
        </div>
      )}
      {auth.type === 'basic' && (
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass} htmlFor={`${id}-user`}>
              Username
            </label>
            <input
              id={`${id}-user`}
              value={auth.username}
              onChange={(event) => onChange({ ...auth, username: event.target.value })}
              className={inputClass}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor={`${id}-password`}>
              Password
            </label>
            <input
              id={`${id}-password`}
              type="password"
              value={auth.password}
              onChange={(event) => onChange({ ...auth, password: event.target.value })}
              className={inputClass}
            />
          </div>
        </div>
      )}
      {auth.type === 'apikey' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass} htmlFor={`${id}-key-name`}>
                Name
              </label>
              <input
                id={`${id}-key-name`}
                value={auth.keyName}
                placeholder="X-API-Key"
                spellCheck={false}
                onChange={(event) => onChange({ ...auth, keyName: event.target.value })}
                className={`${inputClass} font-mono`}
              />
            </div>
            <div>
              <label className={labelClass} htmlFor={`${id}-key-value`}>
                Value
              </label>
              <input
                id={`${id}-key-value`}
                type="password"
                value={auth.keyValue}
                onChange={(event) => onChange({ ...auth, keyValue: event.target.value })}
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>
          <div>
            <span className={labelClass}>Send as</span>
            <Segmented<'header' | 'query'>
              label="Send as"
              compact
              value={auth.keyIn}
              onChange={(keyIn) => onChange({ ...auth, keyIn })}
              options={[
                ['header', 'Header'],
                ['query', 'Query parameter'],
              ]}
            />
          </div>
        </div>
      )}
      {auth.type === 'oauth2' && (
        <div className="space-y-3">
          <div>
            <span className={labelClass}>Grant type</span>
            <Segmented<OAuthGrant>
              label="Grant type"
              compact
              value={auth.grantType}
              onChange={(grantType) => onChange({ ...auth, grantType })}
              options={(Object.keys(GRANT_LABELS) as OAuthGrant[]).map((grant) => [grant, GRANT_LABELS[grant]])}
            />
          </div>
          {auth.grantType === 'authorization_code' && field('authUrl', 'Authorization URL', { placeholder: 'https://id.example.com/oauth2/authorize' })}
          {auth.grantType === 'device_code' && (
            <div>
              {field('authUrl', 'Device authorization URL', { placeholder: 'https://id.example.com/oauth2/device/code' })}
              <p className="mt-1 text-[11px] leading-relaxed text-(--c-626b7a)">
                For apps that cannot receive a redirect: the provider gives a code, you approve it on its page (in any browser
                or on another device), and the app picks up the token.
              </p>
            </div>
          )}
          {field('tokenUrl', 'Token URL', { placeholder: 'https://id.example.com/oauth2/token' })}
          <div className="grid grid-cols-2 gap-3">
            {field('clientId', 'Client ID')}
            {field('clientSecret', 'Client secret', { secret: true, placeholder: 'Leave empty for public clients' })}
          </div>
          {auth.grantType === 'password' && (
            <div className="grid grid-cols-2 gap-3">
              {field('username', 'Username', { mono: false })}
              {field('password', 'Password', { secret: true })}
            </div>
          )}
          {field('scope', 'Scope', { placeholder: 'openid profile api.read' })}
          {auth.grantType === 'authorization_code' && (
            <div>
              {field('redirectUri', 'Redirect URL', { placeholder: DEFAULT_REDIRECT_URI })}
              <p className="mt-1 text-[11px] leading-relaxed text-(--c-626b7a)">
                Register this address with the provider. During sign-in the app listens on it (a local http:// address with a
                port).
              </p>
            </div>
          )}
          <div>
            <span className={labelClass}>Send client credentials</span>
            <Segmented<'basic' | 'body'>
              label="Send client credentials"
              compact
              value={auth.clientAuth}
              onChange={(clientAuth) => onChange({ ...auth, clientAuth })}
              options={[
                ['basic', 'As Basic auth header'],
                ['body', 'In the request body'],
              ]}
            />
          </div>
          {auth.grantType === 'authorization_code' && (
            <Toggle
              label="PKCE"
              hint="Sends a code challenge (S256); most providers expect it."
              checked={auth.usePkce}
              onChange={(usePkce) => onChange({ ...auth, usePkce })}
            />
          )}
          {oauth && <OAuthTokenPanel {...oauthRequest(auth, oauth)} />}
        </div>
      )}
      {(auth.type === 'bearer' || auth.type === 'basic' || auth.type === 'apikey' || auth.type === 'oauth2') && (
        <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
          {note ?? (
            <>
              Saved tokens, passwords, keys and client secrets are stored encrypted (the key is in the OS credential store),
              and history keeps none of them. A <span className="font-mono">{'{{variable}}'}</span> is saved as typed.
              {auth.type === 'oauth2' && ' Access tokens stay in the app and are added when the request is sent.'}
            </>
          )}
        </p>
      )}
    </div>
  );
}
