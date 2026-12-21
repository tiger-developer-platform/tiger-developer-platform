import type { HttpMethod, HttpTlsProtocol } from '@tiger-developer-platform/contracts';

import { graphqlFromBody } from '@tiger-developer-platform/http-engine/graphql';
import {
  createOptions,
  createRequest,
  HTTP_METHODS,
  keyValue,
  multipartRow,
  NO_AUTH,
  paramsFromUrl,
  splitUrl,
  TLS_PROTOCOLS,
  type HttpRequestDraft,
  type KeyValue,
  type MultipartRow,
  type RequestOptions,
} from '@tiger-developer-platform/http-engine/request';

/** Last part of a path, for / and \\ separators. */
const baseName = (filePath: string) => filePath.split(/[\\/]/).pop() || filePath;

/** The text looks like a cURL command. */
export const isCurlCommand = (text: string) => /^\s*curl(\.exe)?\s/i.test(text);

/**
 * Splits a command line into words, as a POSIX shell would: single and double
 * quotes, $'…' strings, backslash escapes and line continuations. Commands
 * copied for Windows cmd (^ escapes) and PowerShell (` continuations) work too.
 */
export function shellWords(command: string): string[] {
  let input = command.replace(/\r\n?/g, '\n');
  // cmd: ^ escapes the next character; continuation lines end with ^.
  // (Chrome writes ^"{^\^"a^\^":1}^" for {"a":1}: without the carets it is a quoted string.)
  if (/\^[\n"]/.test(input)) {
    input = input.replace(/\^\n/g, ' ').replace(/\^([\s\S])/g, '$1');
  }
  input = input.replace(/\\\n/g, ' ').replace(/`\n/g, ' ');

  const words: string[] = [];
  let word = '';
  let started = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (/\s/.test(char)) {
      if (started) words.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (char === "'") {
      const end = input.indexOf("'", i + 1);
      word += input.slice(i + 1, end === -1 ? undefined : end);
      i = end === -1 ? input.length : end;
    } else if (char === '$' && input[i + 1] === "'") {
      i += 2;
      for (; i < input.length && input[i] !== "'"; i++) {
        if (input[i] !== '\\') {
          word += input[i];
          continue;
        }
        const next = input[++i];
        word += { n: '\n', t: '\t', r: '\r', '0': '\0' }[next] ?? next ?? '';
      }
    } else if (char === '"') {
      for (i += 1; i < input.length && input[i] !== '"'; i++) {
        if (input[i] === '\\' && /["\\$`\n]/.test(input[i + 1] ?? '')) i += 1;
        word += input[i];
      }
    } else if (char === '\\') {
      word += input[++i] ?? '';
    } else {
      word += char;
    }
  }
  if (started) words.push(word);
  return words;
}

/** Options that take a value. */
const VALUE_OPTIONS: Record<string, string> = {
  '-X': 'request',
  '--request': 'request',
  '-H': 'header',
  '--header': 'header',
  '-d': 'data',
  '--data': 'data',
  '--data-raw': 'data-raw',
  '--data-binary': 'data',
  '--data-ascii': 'data',
  '--data-urlencode': 'data-urlencode',
  '--json': 'json',
  '-F': 'form',
  '--form': 'form',
  '--form-string': 'form-string',
  '-u': 'user',
  '--user': 'user',
  '-A': 'user-agent',
  '--user-agent': 'user-agent',
  '-e': 'referer',
  '--referer': 'referer',
  '-b': 'cookie',
  '--cookie': 'cookie',
  '--url': 'url',
  '-m': 'max-time',
  '--max-time': 'max-time',
  '--oauth2-bearer': 'bearer',
  // Read and ignored.
  '-o': '',
  '--output': '',
  '-x': '',
  '--proxy': '',
  '-w': '',
  '--write-out': '',
  '--connect-timeout': '',
  '--retry': '',
  '--cacert': '',
  '--cert': '',
  '-E': '',
  '--key': '',
  '-T': '',
  '--upload-file': '',
  '-c': '',
  '--cookie-jar': '',
  '--resolve': '',
  '--limit-rate': '',
  '-r': '',
  '--range': '',
  '-z': '',
  '--time-cond': '',
  '--interface': '',
  '--max-redirs': 'max-redirs',
  '--ciphers': 'ciphers',
  '--tls13-ciphers': 'ciphers',
  '--tls-max': 'tls-max',
};

/** Flags (no value) that change the request. */
const FLAGS: Record<string, string> = {
  '-L': 'location',
  '--location': 'location',
  '-G': 'get',
  '--get': 'get',
  '-I': 'head',
  '--head': 'head',
  '-k': 'insecure',
  '--insecure': 'insecure',
  '--location-trusted': 'location-trusted',
  '--post301': 'post',
  '--post302': 'post',
  '--post303': 'post',
  '--http2': 'http2',
  '--http2-prior-knowledge': 'http2',
  '--tlsv1': 'tls-min:TLSv1',
  '--tlsv1.0': 'tls-min:TLSv1',
  '--tlsv1.1': 'tls-min:TLSv1.1',
  '--tlsv1.2': 'tls-min:TLSv1.2',
  '--tlsv1.3': 'tls-min:TLSv1.3',
};

export interface CurlImport {
  request: HttpRequestDraft;
  /** Parts of the command that were not imported. */
  warnings: string[];
}

const encodeForm = (text: string) => encodeURIComponent(text).replace(/%20/g, '+');

/** TLS versions outside curl's --tlsv1.x (lowest) and --tls-max (highest). */
function tlsOutside(min: HttpTlsProtocol | null, max: HttpTlsProtocol | null): HttpTlsProtocol[] {
  // curl's lowest default is TLS 1.2 here too.
  const low = TLS_PROTOCOLS.indexOf(min ?? 'TLSv1.2');
  const high = TLS_PROTOCOLS.indexOf(max ?? 'TLSv1.3');
  return TLS_PROTOCOLS.filter((_, index) => index < low || index > high);
}

/** Turns a cURL command into a request. Throws when there is no URL. */
export function parseCurl(command: string): CurlImport {
  const words = shellWords(command.trim());
  if (!/^curl(\.exe)?$/i.test(words[0] ?? '')) throw new Error('The command does not start with curl.');

  const warnings: string[] = [];
  let url = '';
  let method: string | null = null;
  const headers: KeyValue[] = [];
  const data: string[] = [];
  const form: MultipartRow[] = [];
  let insecure = false;
  let json = false;
  let user: string | null = null;
  let bearer: string | null = null;
  let followRedirects = false;
  let get = false;
  let head = false;
  let timeoutSeconds = 30;
  const options: Partial<RequestOptions> = {};
  let tlsMin: HttpTlsProtocol | null = null;
  let tlsMax: HttpTlsProtocol | null = null;
  const ciphers: string[] = [];

  const flag = (name: string | undefined) => {
    if (name === 'location') followRedirects = true;
    else if (name === 'location-trusted') {
      followRedirects = true;
      options.followAuthorizationHeader = true;
    } else if (name === 'post') options.followOriginalMethod = true;
    else if (name === 'http2') options.httpVersion = 'auto';
    else if (name === 'get') get = true;
    else if (name === 'head') head = true;
    else if (name === 'insecure') insecure = true;
    else if (name?.startsWith('tls-min:')) tlsMin = name.slice('tls-min:'.length) as HttpTlsProtocol;
  };

  const take = (option: string, value: string | undefined) => {
    if (value === undefined) throw new Error(`${option} needs a value.`);
    switch (VALUE_OPTIONS[option]) {
      case 'request':
        method = value.toUpperCase();
        break;
      case 'header': {
        const colon = value.indexOf(':');
        if (colon > 0) headers.push(keyValue(value.slice(0, colon).trim(), value.slice(colon + 1).trim()));
        break;
      }
      case 'data':
      case 'data-raw':
        if (value.startsWith('@') && VALUE_OPTIONS[option] === 'data') warnings.push(`Body from a file (${value}) was not read.`);
        data.push(value);
        break;
      case 'data-urlencode': {
        const equals = value.indexOf('=');
        data.push(equals === -1 ? encodeForm(value) : `${value.slice(0, equals)}=${encodeForm(value.slice(equals + 1))}`);
        break;
      }
      case 'json':
        json = true;
        data.push(value);
        break;
      case 'form':
      case 'form-string': {
        const equals = value.indexOf('=');
        const name = equals === -1 ? value : value.slice(0, equals);
        const fieldValue = equals === -1 ? '' : value.slice(equals + 1);
        if (VALUE_OPTIONS[option] === 'form' && fieldValue.startsWith('@')) {
          // name=@path;type=mime;filename=name
          const [filePath, ...settings] = fieldValue.slice(1).split(';');
          const setting = (key: string) => settings.find((item) => item.startsWith(`${key}=`))?.slice(key.length + 1);
          form.push(
            multipartRow(name, '', {
              fileName: setting('filename') ?? baseName(filePath),
              size: 0,
              contentType: setting('type') ?? '',
              path: filePath,
            }),
          );
        } else if (VALUE_OPTIONS[option] === 'form' && fieldValue.startsWith('<')) {
          warnings.push(`Field "${name}" reads its text from a file (${fieldValue.slice(1)}); it was left empty.`);
          form.push(multipartRow(name, ''));
        } else {
          form.push(multipartRow(name, fieldValue));
        }
        break;
      }
      case 'user':
        user = value;
        break;
      case 'bearer':
        bearer = value;
        break;
      case 'user-agent':
        headers.push(keyValue('User-Agent', value));
        break;
      case 'referer':
        headers.push(keyValue('Referer', value));
        break;
      case 'cookie':
        if (value.includes('=')) headers.push(keyValue('Cookie', value));
        else warnings.push(`Cookies from a file (${value}) were not read.`);
        break;
      case 'url':
        url = value;
        break;
      case 'max-redirs': {
        const count = Number(value);
        // -1 is curl's "no limit".
        if (Number.isInteger(count)) options.maxRedirects = count < 0 ? 100 : Math.min(100, count);
        break;
      }
      case 'ciphers':
        ciphers.push(...value.split(/[:,\s]+/).filter(Boolean));
        break;
      case 'tls-max': {
        const version = `TLSv${value === '1.0' ? '1' : value}` as HttpTlsProtocol;
        if (TLS_PROTOCOLS.includes(version)) tlsMax = version;
        break;
      }
      case 'max-time': {
        const seconds = Number(value);
        if (Number.isFinite(seconds) && seconds > 0) timeoutSeconds = Math.min(600, Math.max(1, Math.ceil(seconds)));
        break;
      }
      default:
        break;
    }
  };

  for (let i = 1; i < words.length; i++) {
    const word = words[i];
    if (word === '--') {
      url ||= words[i + 1] ?? '';
      break;
    }
    if (word.startsWith('--')) {
      const equals = word.indexOf('=');
      const option = equals === -1 ? word : word.slice(0, equals);
      if (option in VALUE_OPTIONS) take(option, equals === -1 ? words[++i] : word.slice(equals + 1));
      else flag(FLAGS[option]);
      continue;
    }
    if (word.startsWith('-') && word.length > 1) {
      // Short options can be grouped (-sSL) and take their value attached (-XPOST) or next.
      for (let j = 1; j < word.length; j++) {
        const option = `-${word[j]}`;
        if (option in VALUE_OPTIONS) {
          const attached = word.slice(j + 1);
          take(option, attached || words[++i]);
          break;
        }
        flag(FLAGS[option]);
      }
      continue;
    }
    if (!url) url = word;
  }

  if (!url) throw new Error('The command has no URL.');

  // -G sends the data as query parameters.
  if (get && data.length) {
    const { base, query, hash } = splitUrl(url);
    url = `${base}?${[query, ...data].filter(Boolean).join('&')}${hash}`;
    data.length = 0;
  }

  const finalMethod = head ? 'HEAD' : (method ?? (data.length || form.length ? 'POST' : 'GET'));
  if (!HTTP_METHODS.includes(finalMethod as HttpMethod)) warnings.push(`The ${finalMethod} method is not supported; GET is used.`);

  const draft: Partial<HttpRequestDraft> = {
    method: HTTP_METHODS.includes(finalMethod as HttpMethod) ? (finalMethod as HttpMethod) : 'GET',
    url,
    params: paramsFromUrl(url, []),
    options: createOptions({
      ...options,
      followRedirects,
      timeoutSeconds,
      insecure,
      ...(tlsMin || tlsMax ? { tlsDisabledProtocols: tlsOutside(tlsMin, tlsMax) } : {}),
      ...(ciphers.length ? { ciphers } : {}),
    }),
  };

  const headerValue = (name: string) => headers.find((row) => row.name.toLowerCase() === name)?.value;
  const dropHeader = (name: string) => {
    const index = headers.findIndex((row) => row.name.toLowerCase() === name);
    if (index !== -1) headers.splice(index, 1);
  };

  // Body: JSON, a form, or text.
  const body = data.join('&');
  const contentType = (headerValue('content-type') ?? '').toLowerCase();
  if (form.length) {
    draft.bodyMode = 'multipart';
    draft.multipart = form;
    if (contentType.startsWith('multipart/')) dropHeader('content-type');
  } else if (data.length) {
    const looksJson = /^\s*[[{]/.test(body);
    const graphql = graphqlFromBody(body);
    if (graphql && (!contentType || contentType.includes('json'))) {
      // A body of just query, variables and operationName is a GraphQL request.
      draft.bodyMode = 'graphql';
      draft.graphql = graphql;
      if (contentType === 'application/json') dropHeader('content-type');
    } else if (json || contentType.includes('json') || (!contentType && looksJson)) {
      draft.bodyMode = 'json';
      draft.body = body;
      if (contentType === 'application/json') dropHeader('content-type');
      if (json && (headerValue('accept') ?? '') === 'application/json') dropHeader('accept');
    } else if ((!contentType || contentType.startsWith('application/x-www-form-urlencoded')) && /^[^=&\s]+=[^&]*(&[^=&\s]+=[^&]*)*$/.test(body)) {
      draft.bodyMode = 'form';
      draft.form = paramsFromUrl(`?${body}`, []);
      dropHeader('content-type');
    } else {
      draft.bodyMode = 'text';
      draft.body = body;
    }
  }

  // Auth: -u and Authorization headers go to the Auth tab.
  const authorization = headerValue('authorization');
  if (user !== null) {
    const colon = (user as string).indexOf(':');
    draft.auth = {
      ...NO_AUTH,
      type: 'basic',
      username: colon === -1 ? user : (user as string).slice(0, colon),
      password: colon === -1 ? '' : (user as string).slice(colon + 1),
    };
  } else if (bearer !== null) {
    draft.auth = { ...NO_AUTH, type: 'bearer', token: bearer };
  } else if (authorization && /^bearer\s+/i.test(authorization)) {
    draft.auth = { ...NO_AUTH, type: 'bearer', token: authorization.replace(/^bearer\s+/i, '') };
    dropHeader('authorization');
  } else if (authorization && /^basic\s+/i.test(authorization)) {
    try {
      const decoded = atob(authorization.replace(/^basic\s+/i, '').trim());
      const colon = decoded.indexOf(':');
      draft.auth = {
        ...NO_AUTH,
        type: 'basic',
        username: colon === -1 ? decoded : decoded.slice(0, colon),
        password: colon === -1 ? '' : decoded.slice(colon + 1),
      };
      dropHeader('authorization');
    } catch {
      // Not valid base64: keep the header as it is.
    }
  }

  draft.headers = headers;
  return { request: createRequest(draft), warnings: [...new Set(warnings)] };
}
