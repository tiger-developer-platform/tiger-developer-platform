import type { MessagingFilter, MessagingMessage, MessagingStart } from '@tiger-developer-platform/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { messagingApi } from './api';

export interface MessageQuery {
  partition: number | null;
  start: MessagingStart;
  limit: number;
  filter: MessagingFilter | null;
}

export type MessagesStatus = 'idle' | 'reading' | 'starting' | 'live';

interface State {
  messages: MessagingMessage[];
  status: MessagesStatus;
  error: string | null;
  /** More can be read after the last one. */
  cursor: string | null;
  scanned: number;
  unfinished: boolean;
  warnings: string[];
  /** Live: messages that were left out because too many arrived. */
  skipped: number;
  /** The question the list answers; null before the first one. */
  query: MessageQuery | null;
}

/** The live view keeps this many, and forgets the oldest. */
export const LIVE_LIMIT = 1000;
/** New messages are shown together, so that a busy topic does not redraw the list all the time. */
const LIVE_REDRAW_MS = 250;

const EMPTY: State = { messages: [], status: 'idle', error: null, cursor: null, scanned: 0, unfinished: false, warnings: [], skipped: 0, query: null };

/** The messages of one topic or queue: pages of them, or the new ones as they arrive. */
export function useMessages(connectionId: string, destination: string) {
  const [state, setState] = useState<State>(EMPTY);
  const running = useRef<AbortController | null>(null);

  /** Ends what is going on, and starts something new. */
  const begin = () => {
    running.current?.abort();
    const own = new AbortController();
    running.current = own;
    return own;
  };
  useEffect(() => () => running.current?.abort(), []);

  const ask = useCallback(
    async (query: MessageQuery, cursor: string | null) => {
      const own = begin();
      try {
        const result = await messagingApi.read(connectionId, { destination, ...query, ...(cursor ? { cursor } : {}) }, own.signal);
        if (own.signal.aborted) return;
        setState((before) => ({
          ...EMPTY,
          ...result,
          messages: cursor ? [...before.messages, ...result.messages] : result.messages,
          scanned: (cursor ? before.scanned : 0) + result.scanned,
          query,
        }));
      } catch (error) {
        if (!own.signal.aborted) setState((before) => ({ ...before, status: 'idle', error: errorMessage(error, 'The messages could not be read.') }));
      }
    },
    [connectionId, destination],
  );

  const read = useCallback(
    (query: MessageQuery) => {
      setState({ ...EMPTY, status: 'reading', query });
      return ask(query, null);
    },
    [ask],
  );
  const more = () => {
    if (!state.query || !state.cursor) return;
    setState({ ...state, status: 'reading', error: null });
    void ask(state.query, state.cursor);
  };

  const live = async (query: MessageQuery) => {
    const own = begin();
    setState({ ...EMPTY, status: 'starting', query });
    let waiting: MessagingMessage[] = [];
    let skipped = 0;
    let timer = 0;
    const show = () => {
      timer = 0;
      const [fresh, left] = [waiting.reverse(), skipped];
      waiting = [];
      skipped = 0;
      // The newest is on top, as when reading.
      if (!own.signal.aborted) setState((before) => ({ ...before, messages: [...fresh, ...before.messages].slice(0, LIVE_LIMIT), scanned: before.scanned + fresh.length + left, skipped: before.skipped + left }));
    };
    let error: string | null = null;
    try {
      await messagingApi.tail(
        connectionId,
        { destination, partition: query.partition, filter: query.filter },
        (event) => {
          if (own.signal.aborted) return;
          if (event.type === 'started') setState((before) => ({ ...before, status: 'live' }));
          else if (event.type === 'error') error = event.message;
          else {
            waiting.push(...event.messages);
            skipped += event.skipped;
            timer ||= window.setTimeout(show, LIVE_REDRAW_MS);
          }
        },
        own.signal,
      );
      error ??= 'The connection to the broker ended.';
    } catch (failure) {
      error = errorMessage(failure, 'The connection to the broker ended.');
    }
    if (own.signal.aborted) return;
    window.clearTimeout(timer);
    show();
    setState((before) => ({ ...before, status: 'idle', error }));
  };

  const stop = () => {
    running.current?.abort();
    setState((before) => ({ ...before, status: 'idle' }));
  };

  return { ...state, read, more, live, stop };
}
