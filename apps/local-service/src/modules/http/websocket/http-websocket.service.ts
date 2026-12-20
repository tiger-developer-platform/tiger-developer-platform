import { randomUUID } from 'node:crypto';

import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, Optional } from '@nestjs/common';
import type { HttpWebSocketConnect, HttpWebSocketEvent, HttpWebSocketMessage } from '@tiger-developer-platform/contracts';
import { WebSocket } from 'undici';

import { HttpClientService } from '../http-client.service';
import { OAuthService } from '../oauth/oauth.service';

/** Messages larger than this are shown cut short (the whole message is still received or sent). */
const SHOWN_LIMIT = 1024 * 1024;
const HANDSHAKE_TIMEOUT_MS = 30_000;
/** Open connections at a time (each is a tab in the app). */
const MAX_CONNECTIONS = 50;

interface Connection {
  socket: WebSocket;
  emit: (event: HttpWebSocketEvent) => void;
}

/**
 * WebSocket connections of the HTTP client. They run here, like requests, so
 * headers, the proxy, client certificates and OAuth apply; the app gets the
 * events as a stream and sends messages with separate calls.
 */
@Injectable()
export class HttpWebSocketService implements OnModuleDestroy {
  private readonly connections = new Map<string, Connection>();

  constructor(
    private readonly client: HttpClientService,
    @Optional() private readonly oauth?: OAuthService,
  ) {}

  onModuleDestroy() {
    for (const { socket } of this.connections.values()) socket.close(1001, 'The service is stopping.');
    this.connections.clear();
  }

  /**
   * Connects and reports events until the connection closes (the returned
   * promise then resolves). `stop` closes it, for example when the app goes away.
   */
  async connect(request: HttpWebSocketConnect, emit: (event: HttpWebSocketEvent) => void, stop: AbortSignal): Promise<void> {
    if (this.connections.size >= MAX_CONNECTIONS) throw new BadRequestException('Too many WebSocket connections are open; close some first.');
    let url: URL;
    try {
      url = new URL(request.url.trim());
    } catch {
      throw new BadRequestException('The address is not valid.');
    }
    if (!['ws:', 'wss:', 'http:', 'https:'].includes(url.protocol)) throw new BadRequestException('The address must start with ws:// or wss://.');

    const headers: Record<string, string> = {};
    for (const header of request.headers) headers[header.name.toLowerCase()] = header.value;
    if (request.oauth && !('authorization' in headers)) {
      if (!this.oauth) throw new BadRequestException('OAuth 2.0 is not available.');
      headers.authorization = `Bearer ${await this.oauth.accessToken(request.oauth)}`;
    }

    const id = randomUUID();
    const dispatcher = this.client.dispatcher(request.insecure === true);
    const socket = new WebSocket(url, {
      protocols: request.protocols ?? [],
      headers,
      ...(dispatcher ? { dispatcher } : {}),
    });
    socket.binaryType = 'arraybuffer';
    this.connections.set(id, { socket, emit });

    await new Promise<void>((resolve) => {
      let opened = false;
      let lastError: string | null = null;
      const timer = setTimeout(() => {
        if (opened) return;
        lastError = `No answer to the WebSocket handshake within ${HANDSHAKE_TIMEOUT_MS / 1000} s.`;
        socket.close();
      }, HANDSHAKE_TIMEOUT_MS);
      const onStop = () => socket.close(1000, 'Closed by the app.');
      stop.addEventListener('abort', onStop, { once: true });

      socket.addEventListener('open', () => {
        opened = true;
        clearTimeout(timer);
        emit({ type: 'open', id, protocol: socket.protocol, at: Date.now() });
      });
      socket.addEventListener('message', (event) => {
        emit(messageEvent('in', event.data as string | ArrayBuffer));
      });
      socket.addEventListener('error', (event) => {
        lastError = socketError(event, url, opened);
        emit({ type: 'error', message: lastError, at: Date.now() });
      });
      socket.addEventListener('close', (event) => {
        clearTimeout(timer);
        stop.removeEventListener('abort', onStop);
        this.connections.delete(id);
        if (!opened && !lastError) emit({ type: 'error', message: `The server refused the WebSocket connection to ${url.host}.`, at: Date.now() });
        emit({ type: 'close', code: event.code, reason: event.reason, at: Date.now() });
        resolve();
      });
    });
  }

  /** Sends a message; it is reported in the connection's stream as an outgoing message. */
  send(id: string, message: HttpWebSocketMessage): void {
    const connection = this.open(id);
    const data = message.binary ? Buffer.from(message.data, 'base64') : message.data;
    connection.socket.send(data);
    connection.emit(messageEvent('out', message.binary ? new Uint8Array(data as Buffer).buffer : message.data));
  }

  close(id: string, code = 1000, reason = ''): void {
    const connection = this.connections.get(id);
    // Already closed: nothing to do.
    if (!connection) return;
    connection.socket.close(code, reason);
  }

  private open(id: string): Connection {
    const connection = this.connections.get(id);
    if (!connection) throw new NotFoundException('The WebSocket connection is closed.');
    if (connection.socket.readyState !== WebSocket.OPEN) throw new BadRequestException('The WebSocket connection is not open.');
    return connection;
  }
}

function messageEvent(direction: 'in' | 'out', data: string | ArrayBuffer): HttpWebSocketEvent {
  if (typeof data === 'string') {
    const size = Buffer.byteLength(data);
    return { type: 'message', direction, data: size > SHOWN_LIMIT ? data.slice(0, SHOWN_LIMIT) : data, binary: false, size, at: Date.now() };
  }
  const bytes = Buffer.from(data);
  return { type: 'message', direction, data: bytes.subarray(0, SHOWN_LIMIT).toString('base64'), binary: true, size: bytes.length, at: Date.now() };
}

/** A readable reason from an undici error event (the cause holds the network or proxy error). */
function socketError(event: Event, url: URL, opened: boolean): string {
  const error = (event as Event & { error?: unknown }).error;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : null;
  const detail = cause?.message ?? (error instanceof Error ? error.message : '');
  if (opened) return detail || 'The WebSocket connection failed.';
  if (/non-101|network error/i.test(detail) || !detail) {
    return `The server at ${url.host} did not accept the WebSocket connection (no 101 Switching Protocols answer). Check the address, headers and auth.`;
  }
  return `Could not connect to ${url.host}: ${detail}`;
}
