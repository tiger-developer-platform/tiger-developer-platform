import type { HttpWebSocketConnect, HttpWebSocketEvent, HttpWebSocketMessage } from '@tiger-developer-platform/contracts';

import { createAuth, createRequest, newId, resolveVariables, toSendRequest, type KeyValue, type RequestAuth, type Variables } from '@tiger-developer-platform/http-engine/request';

export type MessageFormat = 'text' | 'json' | 'binary';

/** A WebSocket connection as edited in a tab (kept with the tab). */
export interface WebSocketDraft {
  url: string;
  headers: KeyValue[];
  /** Subprotocols, separated by commas. */
  protocols: string;
  auth: RequestAuth;
  insecure: boolean;
  /** The message being written, and how it is sent. */
  message: string;
  format: MessageFormat;
}

/** A line of the message log. */
export interface WebSocketEntry {
  id: string;
  kind: 'in' | 'out' | 'info' | 'error';
  data: string;
  /** data is base64. */
  binary: boolean;
  /** Bytes of the whole message (data may be cut short). */
  size: number;
  at: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export function createWebSocketDraft(value: unknown = {}): WebSocketDraft {
  const draft = isObject(value) ? value : {};
  // Rows are read like a request's, so stored drafts are repaired the same way.
  const request = createRequest({ headers: draft.headers });
  const auth = createAuth(draft.auth);
  return {
    url: text(draft.url),
    headers: request.headers,
    protocols: text(draft.protocols),
    // Inheriting needs a collection; WebSocket tabs are not saved in one.
    auth: auth.type === 'inherit' ? { ...auth, type: 'none' } : auth,
    insecure: draft.insecure === true,
    message: text(draft.message),
    format: draft.format === 'json' || draft.format === 'binary' ? draft.format : 'text',
  };
}

/** The address with ws:// added when it has no scheme. */
export function withWebSocketScheme(url: string): string {
  const trimmed = url.trim();
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `ws://${trimmed}`;
}

/** What the service needs to connect: variables filled in, auth as headers (or the OAuth owner), API keys in the query. */
export function toConnect(draft: WebSocketDraft, variables: Variables, oauthOwner: string): HttpWebSocketConnect {
  const request = toSendRequest(
    // The scheme is added after {{variables}} are filled in, since one may hold it.
    createRequest({ method: 'GET', url: withWebSocketScheme(resolveVariables(draft.url, variables)), headers: draft.headers, auth: draft.auth, options: { insecure: draft.insecure } }),
    variables,
    null,
    {},
    oauthOwner,
  );
  const protocols = draft.protocols
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return {
    url: request.url,
    headers: request.headers,
    ...(protocols.length ? { protocols } : {}),
    ...(draft.insecure ? { insecure: true } : {}),
    ...(request.oauth ? { oauth: request.oauth } : {}),
  };
}

/** The message to send, or why it cannot be sent. */
export function toMessage(message: string, format: MessageFormat): { message: HttpWebSocketMessage } | { error: string } {
  if (format === 'json') {
    try {
      JSON.parse(message);
    } catch (error) {
      return { error: `The message is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
    }
    return { message: { data: message } };
  }
  if (format === 'binary') {
    const compact = message.replace(/\s+/g, '');
    if (/^([0-9a-f]{2})+$/i.test(compact)) {
      // Hex bytes, e.g. "01 ff 2a".
      const bytes = compact.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? [];
      return { message: { data: btoa(String.fromCharCode(...bytes)), binary: true } };
    }
    if (!compact || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) {
      return { error: 'Binary messages are written as hex bytes (01 ff 2a) or base64.' };
    }
    return { message: { data: compact, binary: true } };
  }
  return { message: { data: message } };
}

/** Bytes as hex pairs ("01 ff 2a"), cut short after `limit` bytes. */
export function hexBytes(base64: string, limit = 256): string {
  const raw = atob(base64);
  const pairs: string[] = [];
  for (let index = 0; index < Math.min(raw.length, limit); index += 1) pairs.push(raw.charCodeAt(index).toString(16).padStart(2, '0'));
  return pairs.join(' ') + (raw.length > limit ? ' …' : '');
}

/** The log line of a stream event (null: the event only changes the state). */
export function entryOf(event: HttpWebSocketEvent): WebSocketEntry | null {
  const base = { id: newId(), at: event.at, binary: false, size: 0 };
  switch (event.type) {
    case 'open':
      return { ...base, kind: 'info', data: event.protocol ? `Connected (subprotocol ${event.protocol})` : 'Connected' };
    case 'message':
      return { ...base, kind: event.direction, data: event.data, binary: event.binary, size: event.size };
    case 'error':
      return { ...base, kind: 'error', data: event.message };
    case 'close':
      return { ...base, kind: 'info', data: closeText(event.code, event.reason) };
  }
}

const CLOSE_CODES: Record<number, string> = {
  1000: 'normal',
  1001: 'going away',
  1002: 'protocol error',
  1003: 'unsupported data',
  1005: 'no status',
  1006: 'connection lost',
  1007: 'invalid data',
  1008: 'policy violation',
  1009: 'message too big',
  1011: 'server error',
};

export function closeText(code: number, reason: string): string {
  const name = CLOSE_CODES[code];
  return `Disconnected: ${code}${name ? ` ${name}` : ''}${reason ? ` – ${reason}` : ''}`;
}

/** Messages kept per tab; older ones are dropped. */
export const MAX_ENTRIES = 2000;

export const appendEntries = (entries: WebSocketEntry[], added: WebSocketEntry[]) => {
  const all = [...entries, ...added];
  return all.length > MAX_ENTRIES ? all.slice(all.length - MAX_ENTRIES) : all;
};
