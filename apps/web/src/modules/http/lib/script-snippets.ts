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
const expiresAt = Number(tdp.environment.get('tokenExpiresAt') || 0);
if (!tdp.environment.get('token') || Date.now() > expiresAt) {
  const res = await tdp.sendRequest({
    url: '{{baseUrl}}/auth/login',
    method: 'POST',
    header: { 'Content-Type': 'application/json' },
    body: {
      mode: 'raw',
      raw: JSON.stringify({
        username: tdp.environment.get('username'),
        password: tdp.environment.get('password'),
      }),
    },
  });
  if (res.code !== 200) throw new Error('Login failed: HTTP ' + res.code + ' ' + res.text());
  const data = res.json();
  tdp.environment.set('token', data.access_token);
  // A minute early, so that it does not expire on the way.
  tdp.environment.set('tokenExpiresAt', Date.now() + ((data.expires_in || 3600) - 60) * 1000);
}`,
  },
  {
    label: 'Get an OAuth token (client credentials)',
    code: `const res = await tdp.sendRequest({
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
tdp.environment.set('token', res.json().access_token);`,
  },
  {
    label: 'Add a header',
    code: `tdp.request.headers.upsert({ key: 'Authorization', value: 'Bearer ' + tdp.environment.get('token') });`,
  },
  {
    label: 'Set a variable',
    code: `// Kept in the active environment; tdp.collectionVariables keeps it in the collection,
// tdp.variables only for this request.
tdp.environment.set('requestId', crypto.randomUUID());`,
  },
  {
    label: 'Sign the request (timestamp and HMAC)',
    code: `const timestamp = String(Date.now());
const body = tdp.request.body.raw || '';
const signature = await tdp.crypto.hmac('SHA-256', tdp.environment.get('apiSecret'), timestamp + body, 'hex');
tdp.request.headers.upsert({ key: 'X-Timestamp', value: timestamp });
tdp.request.headers.upsert({ key: 'X-Signature', value: signature });`,
  },
  {
    label: 'Basic auth header',
    code: `const credentials = btoa(tdp.environment.get('username') + ':' + tdp.environment.get('password'));
tdp.request.headers.upsert({ key: 'Authorization', value: 'Basic ' + credentials });`,
  },
  {
    label: 'Log to the console',
    code: `console.log('Sending', tdp.request.method, tdp.request.url.toString());`,
  },
];

/** Members of the script API under tdp (pm, Postman's name, is completed too), for completion in the editor. */
const API_COMPLETIONS: Array<{ label: string; detail: string }> = [
  { label: 'tdp.environment.get', detail: '(name) → value of the active environment' },
  { label: 'tdp.environment.set', detail: '(name, value) → kept in the active environment' },
  { label: 'tdp.environment.unset', detail: '(name) → removed from the active environment' },
  { label: 'tdp.environment.has', detail: '(name)' },
  { label: 'tdp.environment.toObject', detail: '() → all variables' },
  { label: 'tdp.environment.name', detail: 'name of the active environment' },
  { label: 'tdp.collectionVariables.get', detail: "(name) → the collection's value" },
  { label: 'tdp.collectionVariables.set', detail: '(name, value) → kept in the collection' },
  { label: 'tdp.collectionVariables.unset', detail: '(name)' },
  { label: 'tdp.variables.get', detail: '(name) → value as the request sees it' },
  { label: 'tdp.variables.set', detail: '(name, value) → for this request only' },
  { label: 'tdp.variables.replaceIn', detail: '(text) → {{variables}} filled in' },
  { label: 'tdp.request.headers.upsert', detail: '({ key, value }) → sets a header' },
  { label: 'tdp.request.headers.add', detail: '({ key, value })' },
  { label: 'tdp.request.headers.remove', detail: '(name)' },
  { label: 'tdp.request.headers.get', detail: '(name)' },
  { label: 'tdp.request.url.toString', detail: '() → the address' },
  { label: 'tdp.request.url.update', detail: '(address)' },
  { label: 'tdp.request.url.query.upsert', detail: '({ key, value }) → sets a query parameter' },
  { label: 'tdp.request.url.query.remove', detail: '(name)' },
  { label: 'tdp.request.method', detail: 'GET, POST… (can be set)' },
  { label: 'tdp.request.body.raw', detail: 'JSON or text body' },
  { label: 'tdp.request.body.update', detail: '(text) → replaces the body' },
  { label: 'tdp.sendRequest', detail: '(url or { url, method, header, body }) → await a response' },
  { label: 'tdp.crypto.hash', detail: "(algorithm, text, 'hex' | 'base64') → await a digest" },
  { label: 'tdp.crypto.hmac', detail: "(algorithm, key, text, 'hex' | 'base64') → await a signature" },
  { label: 'tdp.info.requestName', detail: 'name of the request' },
  { label: 'tdp.info.iteration', detail: 'iteration of a collection run' },
  { label: 'console.log', detail: '(...values) → the Console tab' },
  { label: 'crypto.randomUUID', detail: '() → a random UUID' },
  { label: 'btoa', detail: '(text) → base64' },
  { label: 'atob', detail: '(base64) → text' },
];

/** Completions of the script editor: the API as tdp and as pm, and the other globals. */
export const SCRIPT_COMPLETIONS = [
  ...API_COMPLETIONS,
  ...API_COMPLETIONS.filter((item) => item.label.startsWith('tdp.')).map((item) => ({ ...item, label: `pm${item.label.slice(3)}` })),
];
