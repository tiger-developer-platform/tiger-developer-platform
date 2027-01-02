import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Admin, ClusterTopicMetadata } from '@platformatic/kafka';
import type {
  CreateMessagingDestinationPayload,
  MessagingCapabilities,
  MessagingDestination,
  MessagingDestinationDetail,
  MessagingGroup,
  MessagingMessage,
  MessagingServerInfo,
  MessagingTailEvent,
  ReadMessagesPayload,
  ReadMessagesResult,
  SendMessagesPayload,
  SendMessagesResult,
  TailMessagesPayload,
} from '@tiger-developer-platform/contracts';
import { setTimeout as delay } from 'node:timers/promises';

import { failureOf, looksLikeDeadLetter } from '../failure';
import { matcher, toBytes, toCutData, toData, toHeaders, VALUE_LIMIT } from '../message-data';
import type { MessagingDriver, MessagingTarget } from '../messaging-driver';
import { endOffsets, firstOffsets, listOffsets, loadKafka, TopicLog, withAdmin } from './kafka-client';
import { readableError } from './kafka-errors';
import { readGroups } from './kafka-groups';
import { clientOptions, parseKafkaSettings } from './kafka-settings';
import { parseNewTopic } from './new-topic';
import { decodeCursor, encodeCursor, type LogRecord, type Position, type Range, readLog } from './log-reader';

/** Topic settings worth showing, in this order. */
const PROPERTIES = ['cleanup.policy', 'retention.ms', 'retention.bytes', 'max.message.bytes', 'min.insync.replicas', 'compression.type', 'message.timestamp.type', 'segment.ms', 'segment.bytes', 'delete.retention.ms'];
const TOPIC_RESOURCE = 2;
/** More messages than this in a second cannot be followed by eye, and would only slow the window down. */
const TAIL_PER_SECOND = 300;
/** How long a new topic may take to be known to all brokers. */
const CREATE_WAIT_MS = 5000;

const leaderless = (topic: ClusterTopicMetadata) => topic.partitions.flatMap((partition, index) => (partition.leader < 0 ? [index] : []));
const readable = (topic: ClusterTopicMetadata) => topic.partitions.flatMap((partition, index) => (partition.leader < 0 ? [] : [index]));

export function toMessage(record: LogRecord, limit = VALUE_LIMIT): MessagingMessage {
  const value = record.value ? toCutData(record.value, limit) : null;
  const headers = toHeaders(record.headers);
  return {
    id: `${record.partition}:${record.offset}`,
    partition: record.partition,
    offset: String(record.offset),
    timestamp: record.timestamp,
    key: record.key ? toData(record.key) : null,
    value: value?.data ?? null,
    size: record.value?.byteLength ?? 0,
    cut: value?.cut ?? false,
    headers,
    failure: failureOf(headers),
  };
}

@Injectable()
export class KafkaDriver implements MessagingDriver {
  readonly system = 'kafka' as const;
  readonly capabilities: MessagingCapabilities = { partitions: true, groups: true, keys: true, starts: ['newest', 'oldest', 'time', 'offset'], readWarning: null, create: true };
  readonly secretNames = ['password', 'key', 'keyPassphrase'];

  parseSettings = parseKafkaSettings;

  private async admin<T>(target: MessagingTarget, run: (admin: Admin) => Promise<T>): Promise<T> {
    try {
      return await withAdmin(target.settings, target.secrets, run);
    } catch (error) {
      throw readableError(error, target);
    }
  }

  /** Runs with a topic that is open for reading. */
  private async log<T>(target: MessagingTarget, topic: string, run: (log: TopicLog) => Promise<T>): Promise<T> {
    let log: TopicLog | null = null;
    try {
      log = await TopicLog.open(target.settings, target.secrets, topic);
      return await run(log);
    } catch (error) {
      throw readableError(error, target);
    } finally {
      await log?.close();
    }
  }

  test(target: MessagingTarget): Promise<MessagingServerInfo> {
    return this.admin(target, async (admin) => {
      const topics = await admin.listTopics();
      const { brokers, id } = await admin.metadata({ topics: [] });
      return { summary: `${brokers.size} broker${brokers.size === 1 ? '' : 's'}${id ? `, cluster ${id}` : ''}`, destinations: topics.length };
    });
  }

  destinations(target: MessagingTarget): Promise<MessagingDestination[]> {
    return this.admin(target, async (admin) => {
      const names = await admin.listTopics();
      if (!names.length) return [];
      const { topics } = await admin.metadata({ topics: [...names] });
      const partitions = new Map([...topics].flatMap(([name, topic]) => (topic ? [[name, readable(topic)] as const] : [])));
      // A topic the user may not read fails the whole question; its name is still worth showing.
      const counts = await Promise.all([firstOffsets(admin, partitions), endOffsets(admin, partitions, true)]).catch(() => null);
      return names.map((name) => {
        const topic = topics.get(name);
        const [first, end] = [counts?.[0].get(name), counts?.[1].get(name)];
        return {
          name,
          kind: 'topic' as const,
          messages: first && end ? Number([...end].reduce((sum, [partition, offset]) => sum + offset - (first.get(partition) ?? offset), 0n)) : null,
          partitions: topic?.partitionsCount ?? null,
          deadLetter: looksLikeDeadLetter(name),
        };
      });
    });
  }

  destination(target: MessagingTarget, name: string): Promise<MessagingDestinationDetail> {
    return this.admin(target, async (admin) => {
      const topic = await this.topic(admin, name);
      const partitions = new Map([[name, readable(topic)]]);
      const [counts, configs] = await Promise.all([
        Promise.all([firstOffsets(admin, partitions), endOffsets(admin, partitions, true)]),
        // Needs a right of its own.
        admin.describeConfigs({ resources: [{ resourceType: TOPIC_RESOURCE, resourceName: name, configurationKeys: null }] }).catch(() => []),
      ]);
      const [first, end] = counts.map((offsets) => offsets.get(name));
      const partitionList = topic.partitions.map((partition, index) => ({
        partition: index,
        leader: partition.leader < 0 ? null : partition.leader,
        replicas: partition.replicas.length,
        inSync: partition.isr.length,
        first: first?.get(index)?.toString() ?? null,
        end: end?.get(index)?.toString() ?? null,
      }));
      const values = new Map(configs[0]?.configs.map((config) => [config.name, config.value]));
      return {
        name,
        kind: 'topic' as const,
        messages: partitionList.reduce((sum, { first: from, end: to }) => sum + (from !== null && to !== null ? Number(BigInt(to) - BigInt(from)) : 0), 0),
        partitions: topic.partitionsCount,
        deadLetter: looksLikeDeadLetter(name),
        partitionList,
        properties: PROPERTIES.flatMap((property) => {
          const value = values.get(property);
          return value === null || value === undefined ? [] : [{ name: property, value }];
        }),
      };
    });
  }

  async create(target: MessagingTarget, payload: CreateMessagingDestinationPayload): Promise<void> {
    const { name, partitions, replicas, configs } = parseNewTopic(payload);
    await this.admin(target, async (admin) => {
      await admin.createTopics({ topics: [{ topic: name, partitions, replicas }], configs });
      // The broker answers before the others know the topic, or its partitions have a leader.
      for (const end = Date.now() + CREATE_WAIT_MS; Date.now() < end; await delay(200)) {
        const topic = await admin.metadata({ topics: [name], forceUpdate: true }).then(
          ({ topics }) => topics.get(name),
          () => undefined,
        );
        if (topic?.partitions.length && !leaderless(topic).length) return;
      }
    });
  }

  groups(target: MessagingTarget, destination?: string): Promise<MessagingGroup[]> {
    return this.admin(target, (admin) => readGroups(admin, destination));
  }

  async read(target: MessagingTarget, query: ReadMessagesPayload, signal: AbortSignal): Promise<ReadMessagesResult> {
    const { position, warnings } = await this.admin(target, (admin) => this.start(admin, query));
    signal.throwIfAborted();
    return this.log(target, query.destination, async (log) => {
      const { items, scanned, rest, unfinished } = await readLog(log, position, { limit: query.limit, filter: query.filter, convert: (record) => toMessage(record), signal });
      return { messages: items, scanned, cursor: rest && encodeCursor(rest), unfinished, warnings };
    });
  }

  async message(target: MessagingTarget, destination: string, id: string): Promise<MessagingMessage> {
    const match = /^(\d{1,9}):(\d{1,19})$/.exec(id);
    if (!match) throw new BadRequestException('This is not the place of a message.');
    const offset = BigInt(match[2]);
    return this.log(target, destination, async (log) => {
      const position: Position = { direction: 'oldest', ranges: new Map([[Number(match[1]), { low: offset, high: offset + 1n }]]) };
      const { items } = await readLog(log, position, { limit: 1, filter: null, convert: (record) => toMessage(record, Infinity), signal: new AbortController().signal });
      if (!items.length) throw new NotFoundException('The message is no longer in the topic: its retention or a compaction removed it.');
      return items[0];
    });
  }

  async tail(target: MessagingTarget, query: TailMessagesPayload, emit: (event: MessagingTailEvent) => void, signal: AbortSignal): Promise<void> {
    const positions = await this.admin(target, async (admin) => {
      const topic = await this.topic(admin, query.destination);
      const partitions = this.chosen(topic, query);
      const ends = await endOffsets(admin, new Map([[query.destination, partitions]]));
      return new Map(ends.get(query.destination));
    });
    if (!positions.size) throw new BadRequestException('No partition has a leader now, so nothing can be read.');
    const matches = matcher(query.filter);
    await this.log(target, query.destination, async (log) => {
      if (signal.aborted) return;
      emit({ type: 'started' });
      let second = 0;
      let shown = 0;
      while (!signal.aborted) {
        const slices = await log.fetch(positions);
        const found: LogRecord[] = [];
        for (const [partition, { records, next }] of slices) {
          const at = positions.get(partition)!;
          // A batch is always answered whole, also what is before the asked offset.
          found.push(...records.filter((record) => record.offset >= at && matches(record)));
          if (next > at) positions.set(partition, next);
        }
        if (!found.length || signal.aborted) continue;
        const now = Math.floor(Date.now() / 1000);
        if (now !== second) [second, shown] = [now, 0];
        found.sort((a, b) => a.timestamp - b.timestamp);
        const room = Math.max(0, TAIL_PER_SECOND - shown);
        const messages = room ? found.slice(-room).map((record) => toMessage(record)) : [];
        shown += messages.length;
        emit({ type: 'messages', messages, skipped: found.length - messages.length });
      }
    });
  }

  async send(target: MessagingTarget, { destination, messages }: SendMessagesPayload): Promise<SendMessagesResult> {
    const options = clientOptions(target.settings, target.secrets);
    const kafka = await loadKafka();
    // Sent once: a message whose answer got lost could otherwise be there twice.
    const producer = new kafka.Producer({ ...options, retries: 0 });
    try {
      const { topics } = await producer.metadata({ topics: [destination] });
      const count = topics.get(destination)?.partitionsCount ?? 0;
      if (!count) throw new NotFoundException(`The topic "${destination}" does not exist, or the user may not see it.`);
      let turn = Math.floor(Math.random() * count);
      const result = await producer.send({
        acks: -1,
        autocreateTopics: false,
        repeatOnStaleMetadata: false,
        messages: messages.map((message) => {
          const key = message.key ? toBytes(message.key) : undefined;
          if (message.partition !== null && message.partition >= count) throw new BadRequestException(`The topic "${destination}" has no partition ${message.partition}: its partitions are 0 to ${count - 1}.`);
          return {
            topic: destination,
            key,
            value: message.value ? toBytes(message.value) : undefined,
            // By the key as Java clients do it, so that it is with the other messages of its key.
            partition: message.partition ?? (key ? kafka.compatibilityPartitioner({ topic: destination }, key) % count : turn++ % count),
            // By Buffer, as a header can be there more than once.
            headers: new Map(message.headers.map(({ name, value }) => [Buffer.from(name, 'utf8'), (value ? toBytes(value) : null) as Buffer])),
          };
        }),
      });
      return { sent: messages.length, positions: (result.offsets ?? []).map(({ partition, offset }) => ({ partition, offset: String(offset) })) };
    } catch (error) {
      throw readableError(error, target);
    } finally {
      await producer.close().catch(() => undefined);
    }
  }

  private async topic(admin: Admin, name: string): Promise<ClusterTopicMetadata> {
    const topic = (await admin.metadata({ topics: [name] })).topics.get(name);
    if (!topic) throw new NotFoundException(`The topic "${name}" cannot be opened: it is internal to Kafka.`);
    return topic;
  }

  /** The partitions to read: those that have a leader. */
  private chosen(topic: ClusterTopicMetadata, { partition }: Pick<ReadMessagesPayload, 'partition'>): number[] {
    if (partition === null) return readable(topic);
    if (partition >= topic.partitionsCount) throw new BadRequestException(`The topic has no partition ${partition}.`);
    return readable(topic).filter((index) => index === partition);
  }

  private async start(admin: Admin, query: ReadMessagesPayload): Promise<{ position: Position; warnings: string[] }> {
    const topic = await this.topic(admin, query.destination);
    const partitions = this.chosen(topic, query);
    const without = leaderless(topic).filter((partition) => query.partition === null || query.partition === partition);
    const warnings = without.length ? [`Not read, as they have no leader now: partition ${without.join(', ')}.`] : [];
    if (query.cursor) {
      const position = decodeCursor(query.cursor);
      for (const partition of position.ranges.keys()) if (!partitions.includes(partition)) position.ranges.delete(partition);
      return { position, warnings };
    }
    const asked = new Map([[query.destination, partitions]]);
    const { start } = query;
    const [first, end, chosen] = await Promise.all([firstOffsets(admin, asked), endOffsets(admin, asked), start.from === 'time' ? listOffsets(admin, asked, BigInt(Date.parse(start.time))) : null]);
    const ranges = new Map<number, Range>();
    for (const partition of partitions) {
      let low = first.get(query.destination)?.get(partition) ?? 0n;
      const high = end.get(query.destination)?.get(partition) ?? 0n;
      if (chosen) {
        // -1: nothing is as new as that.
        const at = chosen.get(query.destination)?.get(partition) ?? -1n;
        low = at < 0n ? high : at;
      } else if (start.from === 'offset' && BigInt(start.offset) > low) {
        low = BigInt(start.offset);
      }
      if (low < high) ranges.set(partition, { low, high });
    }
    return { position: { direction: start.from === 'newest' ? 'newest' : 'oldest', ranges }, warnings };
  }
}
