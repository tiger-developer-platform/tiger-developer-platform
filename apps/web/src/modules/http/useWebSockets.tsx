import type { HttpWebSocketEvent } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../core/api/client';
import type { TabPresentation } from '../../core/workbench/types';
import type { TabStore } from '../../core/workbench/useTabStore';
import { httpApi } from './api';
import WebSocketView from './components/WebSocketView';
import type { Environments } from './hooks/useEnvironments';
import { newId, resolveVariables, urlLabel } from '@tiger-developer-platform/http-engine/request';
import { appendEntries, entryOf, toConnect, toMessage, type WebSocketDraft, type WebSocketEntry } from './lib/websocket';
import { createWebSocketTab, isWebSocketTab, openSockets, type HttpModuleTab, type WebSocketTab } from './tabs';

export function presentWebSocketTab(tab: WebSocketTab): TabPresentation {
  const label = tab.title || urlLabel(tab.draft.url) || 'WebSocket';
  return {
    label,
    title: `WebSocket ${tab.draft.url || label}`,
    tooltip: `WebSocket ${tab.draft.url || '(no URL)'}`,
    icon: (
      <span className={`font-mono text-[9.5px] font-bold ${tab.status === 'open' ? 'text-emerald-400' : 'text-violet-400'}`}>WS</span>
    ),
    renamable: true,
  };
}

/** WebSocket tabs of the HTTP client: connecting, the message log, sending. */
export function useWebSockets(store: TabStore<HttpModuleTab>, environments: Environments, onManageEnvironments: () => void) {
  const tabById = (id: string) => store.tabsRef.current.find((tab): tab is WebSocketTab => tab.id === id && isWebSocketTab(tab));
  const update = (id: string, patch: Partial<WebSocketTab>) => store.updateTab<WebSocketTab>(id, patch);
  /** Adds log lines to the tab's current log (events arrive faster than renders). */
  const log = (id: string, entries: WebSocketEntry[], patch: Partial<WebSocketTab> = {}) =>
    store.setTabs((previous) =>
      previous.map((tab) => (tab.id === id && isWebSocketTab(tab) ? { ...tab, ...patch, entries: appendEntries(tab.entries, entries) } : tab)),
    );
  const problem = (id: string, message: string) => log(id, [{ id: newId(), kind: 'error', data: message, binary: false, size: 0, at: Date.now() }]);

  const connect = async (id: string) => {
    const tab = tabById(id);
    if (!tab || tab.status !== 'closed') return;
    if (!tab.draft.url.trim()) return;
    let payload;
    try {
      payload = toConnect(tab.draft, environments.variables, `tab-${tab.id}`);
    } catch (error) {
      problem(id, errorMessage(error, 'The address is not valid.'));
      return;
    }
    const controller = new AbortController();
    openSockets.set(id, controller);
    log(id, [{ id: newId(), kind: 'info', data: `Connecting to ${payload.url}…`, binary: false, size: 0, at: Date.now() }], { status: 'connecting', connectionId: null });
    // Events can come in bursts; they are added together on the next frame.
    let pending: HttpWebSocketEvent[] = [];
    let frame: number | null = null;
    const flush = () => {
      frame = null;
      const events = pending;
      pending = [];
      let patch: Partial<WebSocketTab> = {};
      for (const event of events) {
        if (event.type === 'open') patch = { status: 'open', connectionId: event.id };
        if (event.type === 'close') patch = { status: 'closed', connectionId: null };
      }
      log(id, events.map(entryOf).filter((entry): entry is WebSocketEntry => entry !== null), patch);
    };
    try {
      await httpApi.connectWebSocket(
        payload,
        (event) => {
          pending.push(event);
          frame ??= requestAnimationFrame(flush);
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) problem(id, errorMessage(error, 'The connection failed.'));
    } finally {
      if (frame !== null) cancelAnimationFrame(frame);
      flush();
      if (openSockets.get(id) === controller) openSockets.delete(id);
      // The stream ended (closed, or stopped from here): the tab is no longer connected.
      if (tabById(id)?.status !== 'closed') {
        log(id, controller.signal.aborted ? [{ id: newId(), kind: 'info', data: 'Disconnected', binary: false, size: 0, at: Date.now() }] : [], {
          status: 'closed',
          connectionId: null,
        });
      }
    }
  };

  const disconnect = (id: string) => {
    const tab = tabById(id);
    if (!tab) return;
    if (tab.connectionId) {
      // A clean close: the server's close frame ends the stream.
      httpApi.closeWebSocket(tab.connectionId).catch(() => openSockets.get(id)?.abort());
    } else {
      openSockets.get(id)?.abort();
    }
  };

  const send = (id: string) => {
    const tab = tabById(id);
    if (!tab?.connectionId) return;
    const message = toMessage(resolveVariables(tab.draft.message, environments.variables), tab.draft.format);
    if ('error' in message) {
      problem(id, message.error);
      return;
    }
    httpApi.sendWebSocket(tab.connectionId, message.message).catch((error: unknown) => problem(id, errorMessage(error, 'The message was not sent.')));
  };

  return {
    open: (draft?: Partial<WebSocketDraft>, after?: string) => {
      const tab = createWebSocketTab(draft);
      store.addTab(tab, { after });
      return tab.id;
    },
    render: (tab: WebSocketTab) => (
      <WebSocketView
        tab={tab}
        variables={environments.variables}
        environments={environments}
        onChange={(draft) => update(tab.id, { draft })}
        onConnect={() => void connect(tab.id)}
        onDisconnect={() => disconnect(tab.id)}
        onSend={() => send(tab.id)}
        onClear={() => update(tab.id, { entries: [] })}
        onManageEnvironments={onManageEnvironments}
      />
    ),
  };
}
