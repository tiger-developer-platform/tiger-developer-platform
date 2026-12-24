/**
 * JavaScript run in the script sandbox before a pre-request script. It
 * defines the script API as `tdp` (and as `pm`, its Postman name, so that
 * Postman scripts run unchanged), `console`, `btoa`/`atob` and
 * `crypto.randomUUID` on top of a few host functions:
 *
 *   __host_log(level, text)
 *   __host_send(json)              → Promise<json of the response>
 *   __host_crypto(json)            → Promise<digest text>
 *   __host_uuid()                  → string
 *   __host_generated(name)         → value of a built-in variable ($guid), or undefined
 *
 * `__stateJson` holds the variables and the request; `__result()` returns
 * what the script changed, as JSON.
 */
export const SCRIPT_PRELUDE = String.raw`
'use strict';
const __state = JSON.parse(__stateJson);
const __vars = __state.variables;
const __locals = __state.locals;
const __req = __state.request;
const __changes = { environment: {}, collection: {} };
const __inflight = new Set();
const __callbackErrors = [];
const __hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const __text = (value) =>
  value === undefined || value === null ? '' : typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
const __VARIABLE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

function __format(value) {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  if (value instanceof Error) return value.name + ': ' + value.message;
  if (typeof value === 'function') return '[function ' + (value.name || 'anonymous') + ']';
  if (typeof value === 'object' && value !== null) {
    try {
      return JSON.stringify(value, null, 2);
    } catch (error) {
      return String(value);
    }
  }
  return String(value);
}

const __console = {};
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
  __console[level] = (...args) => __host_log(level, args.map(__format).join(' '));
}
globalThis.console = __console;

const __SCOPE_ERRORS = {
  environment: 'No environment is selected: choose one to keep variables in it, or use tdp.variables.',
  collection: 'The request is not saved in a collection: use tdp.environment or tdp.variables.',
};

function __scope(name) {
  const values = __vars[name];
  const writable = () => {
    if (!__state.scopes[name]) throw new Error(__SCOPE_ERRORS[name]);
  };
  return {
    get: (key) => (__hasOwn(values, String(key)) ? values[String(key)] : undefined),
    has: (key) => __hasOwn(values, String(key)),
    set(key, value) {
      writable();
      const text = __text(value);
      values[String(key)] = text;
      __changes[name][String(key)] = text;
    },
    unset(key) {
      writable();
      delete values[String(key)];
      __changes[name][String(key)] = null;
    },
    clear() {
      writable();
      for (const key of Object.keys(values)) {
        delete values[key];
        __changes[name][key] = null;
      }
    },
    toObject: () => Object.assign({}, values),
    replaceIn: (text) => __replace(text, (key) => (__hasOwn(values, key) ? values[key] : undefined)),
  };
}

function __resolved(key) {
  if (__hasOwn(__locals, key)) return __locals[key];
  if (__hasOwn(__vars.environment, key)) return __vars.environment[key];
  if (__hasOwn(__vars.collection, key)) return __vars.collection[key];
  return undefined;
}

// Values may use other variables, up to a few levels.
function __replace(text, lookup) {
  let resolved = __text(text);
  for (let depth = 0; depth < 5 && resolved.includes('{{'); depth += 1) {
    const next = __replaceOnce(resolved, lookup);
    if (next === resolved) break;
    resolved = next;
  }
  return resolved;
}

function __replaceOnce(text, lookup) {
  return text.replace(__VARIABLE, (match, key) => {
    const own = lookup(key);
    const value = own === undefined ? __host_generated(key) : own;
    return value === undefined ? match : value;
  });
}

const __variables = {
  get: (key) => __resolved(String(key)),
  has: (key) => __resolved(String(key)) !== undefined,
  set(key, value) {
    __locals[String(key)] = __text(value);
  },
  unset(key) {
    delete __locals[String(key)];
  },
  toObject: () => Object.assign({}, __vars.collection, __vars.environment, __locals),
  replaceIn: (text) => __replace(text, __resolved),
};

// --- Headers and query parameters ---------------------------------------------------------

function __pair(args, what) {
  const [first, second] = args;
  if (typeof first === 'string' && second === undefined) {
    const colon = first.indexOf(':');
    if (colon === -1) throw new Error(what + ' must be { key, value } or "Name: value".');
    return { key: first.slice(0, colon).trim(), value: first.slice(colon + 1).trim() };
  }
  if (typeof first === 'string') return { key: first, value: __text(second) };
  if (first && typeof first === 'object' && typeof first.key === 'string') return { key: first.key, value: __text(first.value) };
  throw new Error(what + ' must be { key, value }.');
}

/** A list of { key, value } (headers: names ignore case). */
function __list(read, write, ignoreCase, what) {
  const same = (a, b) => (ignoreCase ? a.toLowerCase() === b.toLowerCase() : a === b);
  const list = {
    get(key) {
      const found = read().find((item) => same(item.key, String(key)));
      return found ? found.value : undefined;
    },
    has: (key) => read().some((item) => same(item.key, String(key))),
    add(...args) {
      write(read().concat([__pair(args, what)]));
    },
    upsert(...args) {
      const item = __pair(args, what);
      const items = read();
      const at = items.findIndex((existing) => same(existing.key, item.key));
      if (at === -1) write(items.concat([item]));
      else write(items.filter((existing, index) => index === at || !same(existing.key, item.key)).map((existing, index) => (index === at ? item : existing)));
    },
    remove(key) {
      const name = typeof key === 'object' && key !== null ? key.key : String(key);
      write(read().filter((item) => !same(item.key, name)));
    },
    clear() {
      write([]);
    },
    all: () => read().map((item) => ({ key: item.key, value: item.value })),
    toObject() {
      const object = {};
      for (const item of read()) object[item.key] = item.value;
      return object;
    },
    each(callback) {
      read().forEach((item) => callback({ key: item.key, value: item.value }));
    },
    count: () => read().length,
  };
  return list;
}

function __splitUrl(url) {
  const hashAt = url.indexOf('#');
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const rest = hashAt === -1 ? url : url.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  return queryAt === -1 ? { base: rest, query: '', hash } : { base: rest.slice(0, queryAt), query: rest.slice(queryAt + 1), hash };
}

function __decode(part) {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '));
  } catch (error) {
    return part;
  }
}

/** Encodes text for a query string but keeps {{variables}} as they are. */
const __encode = (text) =>
  text
    .split(/(\{\{[^{}]*\}\})/)
    .map((part, index) => (index % 2 ? part : encodeURIComponent(part)))
    .join('');

const __query = __list(
  () =>
    __splitUrl(__req.url)
      .query.split('&')
      .filter(Boolean)
      .map((pair) => {
        const equals = pair.indexOf('=');
        return equals === -1 ? { key: __decode(pair), value: '' } : { key: __decode(pair.slice(0, equals)), value: __decode(pair.slice(equals + 1)) };
      }),
  (items) => {
    const { base, hash } = __splitUrl(__req.url);
    const query = items.map((item) => (item.value ? __encode(item.key) + '=' + __encode(item.value) : __encode(item.key))).join('&');
    __req.url = base + (query ? '?' + query : '') + hash;
  },
  false,
  'A query parameter',
);

const __headers = __list(
  () => __req.headers,
  (items) => {
    __req.headers = items.map((item) => ({ key: item.key, value: item.value }));
  },
  true,
  'A header',
);

const __url = {
  toString: () => __req.url,
  update(url) {
    __req.url = __text(url);
  },
  query: __query,
};

const __body = {
  get mode() {
    return __req.body ? 'raw' : 'none';
  },
  get raw() {
    return __req.body ? __req.body.raw : undefined;
  },
  update(value) {
    if (!__req.body) throw new Error('Only a JSON or text body can be changed by a script; this request has none.');
    if (typeof value === 'string') __req.body.raw = value;
    else if (value && typeof value === 'object' && (value.mode === undefined || value.mode === 'raw')) __req.body.raw = __text(value.raw);
    else throw new Error('tdp.request.body.update takes the new text, or { mode: "raw", raw }.');
  },
  toString: () => (__req.body ? __req.body.raw : ''),
};

const __request = {
  get method() {
    return __req.method;
  },
  set method(value) {
    __req.method = __text(value).toUpperCase();
  },
  get url() {
    return __url;
  },
  set url(value) {
    __req.url = __text(value);
  },
  headers: __headers,
  body: __body,
  addHeader: (...args) => __headers.add(...args),
  removeHeader: (key) => __headers.remove(key),
  upsertHeader: (...args) => __headers.upsert(...args),
  toJSON: () => ({ method: __req.method, url: __req.url, header: __headers.all(), body: __req.body }),
};

// --- Sending requests -----------------------------------------------------------------------

function __sendSpec(options) {
  const spec = typeof options === 'string' ? { url: options } : options;
  if (!spec || typeof spec !== 'object') throw new Error('tdp.sendRequest takes a URL or { url, method, header, body }.');
  const url = __variables.replaceIn(spec.url && typeof spec.url === 'object' ? String(spec.url) : __text(spec.url)).trim();
  if (!url) throw new Error('tdp.sendRequest needs a URL.');
  const headers = [];
  const header = spec.header !== undefined ? spec.header : spec.headers;
  if (Array.isArray(header)) {
    for (const item of header) {
      const pair = __pair([item], 'A header');
      if (!item || item.disabled !== true) headers.push({ name: pair.key, value: __variables.replaceIn(pair.value) });
    }
  } else if (header && typeof header === 'object') {
    for (const key of Object.keys(header)) headers.push({ name: key, value: __variables.replaceIn(__text(header[key])) });
  }
  const hasHeader = (name) => headers.some((item) => item.name.toLowerCase() === name);
  let body = null;
  const source = spec.body;
  if (typeof source === 'string') body = __variables.replaceIn(source);
  else if (source && typeof source === 'object') {
    const mode = source.mode;
    if (mode === 'raw') body = __variables.replaceIn(__text(source.raw));
    else if (mode === 'urlencoded') {
      body = (source.urlencoded || [])
        .filter((item) => item && item.disabled !== true)
        .map((item) => encodeURIComponent(__variables.replaceIn(item.key)) + '=' + encodeURIComponent(__variables.replaceIn(__text(item.value))))
        .join('&');
      if (!hasHeader('content-type')) headers.push({ name: 'Content-Type', value: 'application/x-www-form-urlencoded' });
    } else if (mode === 'formdata' || mode === 'file') throw new Error('tdp.sendRequest: ' + mode + ' bodies are not supported; use raw or urlencoded.');
    else if (mode === undefined) {
      body = JSON.stringify(source);
      if (!hasHeader('content-type')) headers.push({ name: 'Content-Type', value: 'application/json' });
    } else throw new Error('tdp.sendRequest: unknown body mode "' + mode + '".');
  }
  return { method: __text(spec.method || 'GET').toUpperCase(), url, headers, body };
}

function __response(data) {
  const headers = __list(
    () => data.headers.map((item) => ({ key: item.name, value: item.value })),
    () => {
      throw new Error('Response headers cannot be changed.');
    },
    true,
    'A header',
  );
  return {
    code: data.status,
    status: data.statusText,
    responseTime: data.totalMs,
    responseSize: data.size,
    headers,
    text: () => data.body,
    json() {
      try {
        return JSON.parse(data.body);
      } catch (error) {
        throw new Error('The response body is not JSON (HTTP ' + data.status + ').');
      }
    },
  };
}

function __track(promise) {
  const tracked = promise.then(
    () => undefined,
    () => undefined,
  );
  __inflight.add(tracked);
  tracked.then(() => __inflight.delete(tracked));
  return promise;
}

function __sendRequest(options, callback) {
  const promise = __track(
    (async () => {
      const spec = __sendSpec(options);
      return __response(JSON.parse(await __host_send(JSON.stringify(spec))));
    })(),
  );
  if (typeof callback !== 'function') return promise;
  __track(
    promise.then(
      (response) => {
        try {
          callback(null, response);
        } catch (error) {
          __callbackErrors.push(error);
        }
      },
      (error) => {
        try {
          callback(error, undefined);
        } catch (thrown) {
          __callbackErrors.push(thrown);
        }
      },
    ),
  );
  return promise;
}

// --- Encoding and crypto --------------------------------------------------------------------

const __B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

globalThis.btoa = (input) => {
  const text = __text(input);
  let output = '';
  for (let i = 0; i < text.length; i += 3) {
    const codes = [text.charCodeAt(i), text.charCodeAt(i + 1), text.charCodeAt(i + 2)];
    for (const code of codes) if (code > 255) throw new Error('btoa: the text has characters outside Latin-1.');
    const [a, b, c] = codes;
    output += __B64[a >> 2] + __B64[((a & 3) << 4) | (b >> 4 || 0)];
    output += i + 1 < text.length ? __B64[((b & 15) << 2) | (c >> 6 || 0)] : '=';
    output += i + 2 < text.length ? __B64[c & 63] : '=';
  }
  return output;
};

globalThis.atob = (input) => {
  const text = __text(input).replace(/[\s=]/g, '');
  let output = '';
  let buffer = 0;
  let bits = 0;
  for (const char of text) {
    const value = __B64.indexOf(char);
    if (value === -1) throw new Error('atob: the text is not base64.');
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((buffer >> bits) & 255);
    }
  }
  return output;
};

globalThis.crypto = { randomUUID: () => __host_uuid() };

const __crypto = {
  hash: (algorithm, text, encoding) => __host_crypto(JSON.stringify({ algorithm, text: __text(text), encoding: encoding || 'hex' })),
  hmac: (algorithm, key, text, encoding) =>
    __host_crypto(JSON.stringify({ algorithm, key: __text(key), text: __text(text), encoding: encoding || 'hex' })),
};

// --- pm -------------------------------------------------------------------------------------

// The data row of a scenario iteration: read-only.
const __row = __state.iterationData || {};
const __iterationData = {
  get: (name) => (Object.prototype.hasOwnProperty.call(__row, name) ? __row[name] : undefined),
  has: (name) => Object.prototype.hasOwnProperty.call(__row, name),
  toObject: () => ({ ...__row }),
};

const __environment = __scope('environment');
Object.defineProperty(__environment, 'name', { value: __state.environmentName, enumerable: true });

const __api = {
  environment: __environment,
  collectionVariables: __scope('collection'),
  variables: __variables,
  get globals() {
    throw new Error('pm.globals is not supported: use tdp.environment or tdp.collectionVariables.');
  },
  request: __request,
  sendRequest: __sendRequest,
  crypto: __crypto,
  info: { eventName: 'prerequest', requestName: __state.requestName, iteration: __state.iteration },
  iterationData: __iterationData,
};

// tdp is the app's name for the API; pm, Postman's, is the same object.
globalThis.tdp = __api;
globalThis.pm = __api;

/** Waits for requests sent without await (callbacks may send more). */
globalThis.__settle = async () => {
  while (__inflight.size) await Promise.all(Array.from(__inflight));
  if (__callbackErrors.length) throw __callbackErrors[0];
};

globalThis.__result = () => JSON.stringify({ changes: __changes, locals: __locals, request: __req, variables: __vars });
`;
