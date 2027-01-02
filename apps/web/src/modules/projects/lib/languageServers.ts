import type { LanguageMessage, LanguageServerRef, LanguageServerState, LanguageServerType } from '@tiger-developer-platform/contracts';
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { ApiError, errorMessage } from '../../../core/api/client';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { languageApi } from '../languageApi';
import type { LanguageAction, LanguageFeatures } from './languageFeatures';
import { pathOf, uriOf } from './languageText';

/**
 * Connects the open files with the language servers of the service. Like the
 * files it lives outside of React. All of a window share one stream of events.
 */

export interface LanguageStatus {
  /** untrusted: the user has to allow it first; off: the user does not want it. */
  state: 'none' | 'off' | 'untrusted' | LanguageServerState['state'];
  /** The server, when there is one for the file. */
  type: LanguageServerType | null;
  activity: string | null;
  error: string | null;
  errors: number;
  warnings: number;
}

interface Client {
  id: string;
  projectId: string;
  path: string;
  view: EditorView;
  /** Puts it into the editor. */
  apply: (extension: Extension) => void;
  status: LanguageStatus;
  /** Counts the attempts: an older one that is still on its way gives up. */
  attempt: number;
  rootUri: string;
  features: LanguageFeatures | null;
}

const NONE: LanguageStatus = { state: 'none', type: null, activity: null, error: null, errors: 0, warnings: 0 };
const ENABLED_KEY = 'tiger.projects.languageServers';
/** The servers take too long with larger files, which are made by programs. */
const MAX_LENGTH = 1_500_000;
const RETRY_MS = 3000;

const windowId = crypto.randomUUID();
const clients = new Map<string, Client>();
const states = new Map<string, LanguageServerState>();
const queues = new Map<string, { server: LanguageServerRef; messages: LanguageMessage[]; sending: boolean }>();
const listeners = new Set<() => void>();
/** Whether the projects are trusted; one that is missing is not known yet. */
let projects = new Map<string, boolean>();
let enabled = readStorage<boolean>(ENABLED_KEY, true);
let onAction: (id: string, action: LanguageAction) => void = () => undefined;
let types: Promise<LanguageServerType[]> | null = null;
let stream: { abort: AbortController; connected: Promise<void> } | null = null;

const keyOf = ({ projectId, type }: LanguageServerRef) => `${projectId}:${type}`;
const refOf = ({ projectId, status }: Client): LanguageServerRef => ({ projectId, type: status.type!.id });
const wants = ({ status: { state } }: Client) => state === 'starting' || state === 'ready' || state === 'failed';
const changed = () => listeners.forEach((listener) => listener());

function setStatus(client: Client, patch: Partial<LanguageStatus>) {
  const next = { ...client.status, ...patch };
  if (JSON.stringify(next) === JSON.stringify(client.status)) return;
  client.status = next;
  changed();
}

const loadTypes = () => {
  types ??= languageApi.types().catch((error: unknown) => {
    types = null;
    throw error;
  });
  return types;
};

const endOf = (path: string) => path.slice(path.lastIndexOf('.')).toLowerCase();

/** Opens the stream of events for as long as a file needs it, as a browser allows few of them. */
function follow(): Promise<void> {
  if (stream) return stream.connected;
  const abort = new AbortController();
  let connected = () => undefined as void;
  let failed: (error: unknown) => void = () => undefined;
  const current = { abort, connected: new Promise<void>((resolve, reject) => ([connected, failed] = [resolve, reject])) };
  current.connected.catch(() => undefined);
  stream = current;
  const ended = (error: unknown) => {
    if (stream !== current) return;
    stream = null;
    states.clear();
    queues.clear();
    failed(error);
    // The service has ended or started again.
    window.setTimeout(() => {
      for (const client of clients.values()) if (wants(client)) void attach(client);
    }, RETRY_MS);
  };
  languageApi
    .events(windowId, abort.signal, (event) => {
      if (event.type === 'connected') connected();
      else if (event.type === 'message') clients.get(event.document)?.features?.receive(event.message);
      else {
        const { server } = event;
        states.set(keyOf(server), server);
        for (const client of clients.values()) if (wants(client) && keyOf(refOf(client)) === keyOf(server)) setStatus(client, { state: server.state, activity: server.activity, error: server.error });
      }
    })
    .then(() => ended(new Error('The service has ended.')), ended);
  return current.connected;
}

function unfollow() {
  if (!stream || [...clients.values()].some(wants)) return;
  const { abort } = stream;
  stream = null;
  states.clear();
  // What was typed last is not needed by anyone anymore.
  queues.clear();
  abort.abort();
}

/** One request at a time, so that the order stays; what comes meanwhile goes together. */
function send(server: LanguageServerRef, message: LanguageMessage) {
  const key = keyOf(server);
  let queue = queues.get(key);
  if (!queue) queues.set(key, (queue = { server, messages: [], sending: false }));
  queue.messages.push(message);
  if (!queue.sending) void flush(key, queue);
}

async function flush(key: string, queue: NonNullable<ReturnType<typeof queues.get>>) {
  queue.sending = true;
  // A change and the question about it are sent together.
  await new Promise((resolve) => setTimeout(resolve));
  while (queue.messages.length && queues.get(key) === queue) {
    try {
      await languageApi.send(windowId, queue.server, queue.messages.splice(0, 500));
    } catch (error) {
      queue.messages = [];
      // The server was stopped meanwhile: once more from the start.
      if (error instanceof ApiError && error.status === 404) for (const client of clients.values()) if (wants(client) && keyOf(refOf(client)) === key) void attach(client);
      break;
    }
  }
  queue.sending = false;
}

function drop(client: Client) {
  // Taking it out of the editor tells the server that the file is closed.
  if (client.features) client.apply([]);
  client.features?.end();
  client.features = null;
}

async function attach(client: Client): Promise<void> {
  const attempt = ++client.attempt;
  const isOld = () => client.attempt !== attempt || clients.get(client.id) !== client;
  drop(client);
  const end = endOf(client.path);
  let type: LanguageServerType | undefined;
  try {
    type = (await loadTypes()).find(({ extensions }) => end in extensions);
  } catch {
    // Without it the editor works as before.
  }
  if (isOld()) return;
  const trusted = projects.get(client.projectId);
  if (!type || trusted === undefined || client.view.state.doc.length > MAX_LENGTH) setStatus(client, NONE);
  else if (!enabled) setStatus(client, { ...NONE, state: 'off', type });
  else if (type.trust && !trusted) setStatus(client, { ...NONE, state: 'untrusted', type });
  else {
    setStatus(client, { ...NONE, state: 'starting', type });
    const server = refOf(client);
    try {
      await follow();
      const [{ rootUri }, { connectLanguage }] = await Promise.all([languageApi.connect(windowId, server), import('./languageFeatures')]);
      if (isOld()) return;
      const known = states.get(keyOf(server));
      const features = await connectLanguage(client.view, {
        uri: uriOf(rootUri, client.path),
        languageId: type.extensions[end],
        send: (message) => send(server, { document: client.id, message }),
        isReady: () => client.status.state === 'ready',
        onAction: (action) => onAction(client.id, action),
        onProblems: (errors, warnings) => setStatus(client, { errors, warnings }),
      });
      if (isOld()) {
        features.end();
        return;
      }
      client.rootUri = rootUri;
      client.features = features;
      client.apply(features.extension);
      if (known) setStatus(client, { state: known.state, activity: known.activity, error: known.error });
    } catch (error) {
      if (!isOld()) setStatus(client, { state: 'failed', activity: null, error: errorMessage(error, 'It could not be started.') });
    }
  }
  unfollow();
}

const attachAll = (which: (client: Client) => boolean) => {
  for (const client of clients.values()) if (which(client)) void attach(client);
};

export const languageServers = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  statusOf: (id: string) => clients.get(id)?.status ?? NONE,
  isEnabled: () => enabled,
  setEnabled(next: boolean) {
    enabled = next;
    writeStorage(ENABLED_KEY, next);
    changed();
    const used = new Map([...clients.values()].filter(wants).map((client) => [keyOf(refOf(client)), refOf(client)]));
    attachAll(() => true);
    // They end at once, not only after a while without files.
    if (!next) for (const server of used.values()) void languageApi.disconnect(windowId, server).catch(() => undefined);
  },
  setActionListener(listener: typeof onAction) {
    onAction = listener;
  },

  /** What is known of the projects; a trusted one is read at once. */
  setProjects(next: Map<string, boolean>) {
    const before = projects;
    projects = next;
    attachAll(({ projectId }) => before.get(projectId) !== next.get(projectId));
  },

  /** A file was opened in the editor, or has another name now. */
  open({ id, projectId, path, view, apply }: Pick<Client, 'id' | 'projectId' | 'path' | 'view' | 'apply'>) {
    const known = clients.get(id);
    if (known) drop(known);
    const client: Client = { id, projectId, path, view, apply, status: NONE, attempt: 0, rootUri: '', features: null };
    clients.set(id, client);
    void attach(client);
  },

  close(id: string) {
    const client = clients.get(id);
    if (!client) return;
    drop(client);
    clients.delete(id);
    // After the message that the file is closed.
    window.setTimeout(unfollow, 1000);
  },

  async restart(id: string): Promise<void> {
    const client = clients.get(id);
    if (!client?.status.type) return;
    if (client.features) await languageApi.restart(refOf(client));
    else await attach(client);
  },

  /** Asks about a place in the text; null when there is no server for it. */
  async ask(id: string, method: string, offset: number, more?: object): Promise<unknown> {
    return (await clients.get(id)?.features?.request(method, offset, more)) ?? null;
  },
  /** The path in the project of an address that the server has named. */
  pathOf(id: string, uri: string): string | null {
    const client = clients.get(id);
    return client ? pathOf(client.rootUri, uri) : null;
  },
  source(id: string, uri: string) {
    return languageApi.source(refOf(clients.get(id)!), uri);
  },
};
