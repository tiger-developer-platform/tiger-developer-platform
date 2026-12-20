/** Ready-made pre-request scripts, offered in the script editor. */
export interface ScriptSnippet {
  label: string;
  code: string;
}

export const SCRIPT_SNIPPETS: ScriptSnippet[] = [
  {
    label: 'Get a token and keep it until it expires',
    code: `// Logs in only when there is no token or it has expired; the token is kept in
// the environment. Set this request's Auth to Bearer Token with {{token}}.
const expiresAt = Number(pm.environment.get('tokenExpiresAt') || 0);
if (!pm.environment.get('token') || Date.now() > expiresAt) {
  const res = await pm.sendRequest({
    url: '{{baseUrl}}/auth/login',
    method: 'POST',
    header: { 'Content-Type': 'application/json' },
    body: {
      mode: 'raw',
      raw: JSON.stringify({
        username: pm.environment.get('username'),
        password: pm.environment.get('password'),
      }),
    },
  });
  if (res.code !== 200) throw new Error('Login failed: HTTP ' + res.code + ' ' + res.text());
  const data = res.json();
  pm.environment.set('token', data.access_token);
  // A minute early, so that it does not expire on the way.
  pm.environment.set('tokenExpiresAt', Date.now() + ((data.expires_in || 3600) - 60) * 1000);
}`,
  },
  {
    label: 'Get an OAuth token (client credentials)',
    code: `const res = await pm.sendRequest({
  url: '{{tokenUrl}}',
  method: 'POST',
  body: {
    mode: 'urlencoded',
    urlencoded: [
      { key: 'grant_type', value: 'client_credentials' },
      { key: 'client_id', value: '{{clientId}}' },
      { key: 'client_secret', value: '{{clientSecret}}' },
    ],
  },
});
pm.environment.set('token', res.json().access_token);`,
  },
  {
    label: 'Add a header',
    code: `pm.request.headers.upsert({ key: 'Authorization', value: 'Bearer ' + pm.environment.get('token') });`,
  },
  {
    label: 'Set a variable',
    code: `// Kept in the active environment; pm.collectionVariables keeps it in the collection,
// pm.variables only for this request.
pm.environment.set('requestId', crypto.randomUUID());`,
  },
  {
    label: 'Sign the request (timestamp and HMAC)',
    code: `const timestamp = String(Date.now());
const body = pm.request.body.raw || '';
const signature = await pm.crypto.hmac('SHA-256', pm.environment.get('apiSecret'), timestamp + body, 'hex');
pm.request.headers.upsert({ key: 'X-Timestamp', value: timestamp });
pm.request.headers.upsert({ key: 'X-Signature', value: signature });`,
  },
  {
    label: 'Basic auth header',
    code: `const credentials = btoa(pm.environment.get('username') + ':' + pm.environment.get('password'));
pm.request.headers.upsert({ key: 'Authorization', value: 'Basic ' + credentials });`,
  },
  {
    label: 'Log to the console',
    code: `console.log('Sending', pm.request.method, pm.request.url.toString());`,
  },
];

/** Members of the script API, for completion in the editor. */
export const SCRIPT_COMPLETIONS: Array<{ label: string; detail: string }> = [
  { label: 'pm.environment.get', detail: '(name) → value of the active environment' },
  { label: 'pm.environment.set', detail: '(name, value) → kept in the active environment' },
  { label: 'pm.environment.unset', detail: '(name) → removed from the active environment' },
  { label: 'pm.environment.has', detail: '(name)' },
  { label: 'pm.environment.toObject', detail: '() → all variables' },
  { label: 'pm.environment.name', detail: 'name of the active environment' },
  { label: 'pm.collectionVariables.get', detail: "(name) → the collection's value" },
  { label: 'pm.collectionVariables.set', detail: '(name, value) → kept in the collection' },
  { label: 'pm.collectionVariables.unset', detail: '(name)' },
  { label: 'pm.variables.get', detail: '(name) → value as the request sees it' },
  { label: 'pm.variables.set', detail: '(name, value) → for this request only' },
  { label: 'pm.variables.replaceIn', detail: '(text) → {{variables}} filled in' },
  { label: 'pm.request.headers.upsert', detail: '({ key, value }) → sets a header' },
  { label: 'pm.request.headers.add', detail: '({ key, value })' },
  { label: 'pm.request.headers.remove', detail: '(name)' },
  { label: 'pm.request.headers.get', detail: '(name)' },
  { label: 'pm.request.url.toString', detail: '() → the address' },
  { label: 'pm.request.url.update', detail: '(address)' },
  { label: 'pm.request.url.query.upsert', detail: '({ key, value }) → sets a query parameter' },
  { label: 'pm.request.url.query.remove', detail: '(name)' },
  { label: 'pm.request.method', detail: 'GET, POST… (can be set)' },
  { label: 'pm.request.body.raw', detail: 'JSON or text body' },
  { label: 'pm.request.body.update', detail: '(text) → replaces the body' },
  { label: 'pm.sendRequest', detail: '(url or { url, method, header, body }) → await a response' },
  { label: 'pm.crypto.hash', detail: "(algorithm, text, 'hex' | 'base64') → await a digest" },
  { label: 'pm.crypto.hmac', detail: "(algorithm, key, text, 'hex' | 'base64') → await a signature" },
  { label: 'pm.info.requestName', detail: 'name of the request' },
  { label: 'pm.info.iteration', detail: 'iteration of a collection run' },
  { label: 'console.log', detail: '(...values) → the Console tab' },
  { label: 'crypto.randomUUID', detail: '() → a random UUID' },
  { label: 'btoa', detail: '(text) → base64' },
  { label: 'atob', detail: '(base64) → text' },
];
