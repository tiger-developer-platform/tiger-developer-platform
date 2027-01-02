import type { ReadMessagesPayload } from '@tiger-developer-platform/contracts';
import { BadRequestException } from '@nestjs/common';

import { matcher, type RawMessage } from '../message-data';

export interface LogRecord extends RawMessage {
  partition: number;
  offset: bigint;
  timestamp: number;
}

/** What a fetch gave for one partition; `next` is where the following fetch goes on. */
export interface Slice {
  records: LogRecord[];
  next: bigint;
}

/** Partitions that can be read from any offset. Waits a moment when there is nothing new. */
export interface PartitionLog {
  fetch(from: ReadonlyMap<number, bigint>): Promise<Map<number, Slice>>;
}

/** Offsets not looked at yet: from `low` up to, but without, `high`. */
export interface Range {
  low: bigint;
  high: bigint;
}

export type Direction = 'newest' | 'oldest';

export interface Position {
  direction: Direction;
  ranges: Map<number, Range>;
}

interface State<T> extends Range {
  partition: number;
  /** Matching messages that were read but not taken yet, the next one first. */
  buffer: Array<{ offset: bigint; timestamp: number; item: T }>;
}

const FIRST_WINDOW = 50n;
const MAX_WINDOW = 20_000n;
/** A refill that takes this long is not made larger. */
const SLOW_MS = 700;
/** Fetches in a row without anything new, after which the rest is taken as empty (compacted or deleted). */
const EMPTY_FETCHES = 3;

const minimum = (a: bigint, b: bigint) => (a < b ? a : b);
const maximum = (a: bigint, b: bigint) => (a > b ? a : b);

/**
 * Takes up to `limit` messages in the order of their time, over all partitions.
 * Kafka only reads forward, so the newest messages are read in windows that go
 * back from the end of each partition. Gives up after `budgetMs`.
 */
export async function readLog<T>(
  log: PartitionLog,
  start: Position,
  { limit, filter, convert, signal, budgetMs = 8000 }: { limit: number; filter: ReadMessagesPayload['filter']; convert: (record: LogRecord) => T; signal: AbortSignal; budgetMs?: number },
): Promise<{ items: T[]; scanned: number; rest: Position | null; unfinished: boolean }> {
  const { direction } = start;
  const matches = matcher(filter);
  const states: State<T>[] = [...start.ranges].map(([partition, range]) => ({ partition, ...range, buffer: [] }));
  const items: T[] = [];
  const deadline = Date.now() + budgetMs;
  let window = maximum(FIRST_WINDOW, BigInt(Math.ceil((limit * 2) / Math.max(1, states.length))));
  let scanned = 0;
  let unfinished = false;

  while (items.length < limit) {
    signal.throwIfAborted();
    // The next message can only be chosen when every partition that has more shows its own.
    const empty = states.filter((state) => state.buffer.length === 0 && state.low < state.high);
    if (empty.length) {
      if (Date.now() > deadline) {
        unfinished = true;
        break;
      }
      const began = Date.now();
      scanned += await refill(log, empty, direction, window, { matches, convert, signal });
      if (Date.now() - began < SLOW_MS) window = minimum(window * 2n, MAX_WINDOW);
      continue;
    }
    const next = nextState(states, direction);
    if (!next) break;
    items.push(next.buffer.shift()!.item);
  }

  const ranges = new Map<number, Range>();
  for (const { partition, low, high, buffer } of states) {
    // What was read but not taken is read again for the next page.
    const range = !buffer.length ? { low, high } : direction === 'newest' ? { low, high: buffer[0].offset + 1n } : { low: buffer[0].offset, high };
    if (range.low < range.high) ranges.set(partition, range);
  }
  return { items, scanned, rest: ranges.size ? { direction, ranges } : null, unfinished };
}

function nextState<T>(states: State<T>[], direction: Direction): State<T> | null {
  let best: State<T> | null = null;
  for (const state of states) {
    if (!state.buffer.length) continue;
    const ahead = best ? state.buffer[0].timestamp - best.buffer[0].timestamp : 0;
    if (!best || (direction === 'newest' ? ahead > 0 : ahead < 0)) best = state;
  }
  return best;
}

/** Reads the next window of each partition into its buffer. Returns how many messages it had. */
async function refill<T>(
  log: PartitionLog,
  states: State<T>[],
  direction: Direction,
  window: bigint,
  { matches, convert, signal }: { matches: (record: LogRecord) => boolean; convert: (record: LogRecord) => T; signal: AbortSignal },
): Promise<number> {
  const ends = new Map<number, { state: State<T>; from: bigint; end: bigint }>();
  const positions = new Map<number, bigint>();
  for (const state of states) {
    const from = direction === 'newest' ? maximum(state.low, state.high - window) : state.low;
    const end = direction === 'newest' ? state.high : minimum(state.high, state.low + window);
    ends.set(state.partition, { state, from, end });
    positions.set(state.partition, from);
  }
  let scanned = 0;
  let idle = 0;
  while (positions.size && idle < EMPTY_FETCHES) {
    signal.throwIfAborted();
    const slices = await log.fetch(positions);
    let moved = false;
    for (const [partition, { records, next }] of slices) {
      const wanted = ends.get(partition);
      const at = positions.get(partition);
      if (!wanted || at === undefined) continue;
      for (const record of records) {
        if (record.offset < at || record.offset >= wanted.end) continue;
        scanned += 1;
        if (matches(record)) wanted.state.buffer.push({ offset: record.offset, timestamp: record.timestamp, item: convert(record) });
      }
      if (next > at) moved = true;
      if (next >= wanted.end) positions.delete(partition);
      else if (next > at) positions.set(partition, next);
    }
    idle = moved ? 0 : idle + 1;
  }
  for (const { state, from, end } of ends.values()) {
    if (direction === 'newest') {
      state.buffer.reverse();
      state.high = from;
    } else {
      state.low = end;
    }
  }
  return scanned;
}

/** The position as text for the next page. */
export const encodeCursor = ({ direction, ranges }: Position): string =>
  Buffer.from(JSON.stringify([direction, [...ranges].map(([partition, { low, high }]) => [partition, String(low), String(high)])])).toString('base64url');

export function decodeCursor(cursor: string): Position {
  try {
    const [direction, ranges] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [Direction, Array<[number, string, string]>];
    if (direction !== 'newest' && direction !== 'oldest') throw new Error('Unknown direction.');
    return { direction, ranges: new Map(ranges.map(([partition, low, high]) => [Number(partition), { low: BigInt(low), high: BigInt(high) }])) };
  } catch {
    throw new BadRequestException('The place to go on from is not valid. Read the messages again.');
  }
}
