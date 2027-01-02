import type { KafkaSettings, MessagingSecrets } from '@tiger-developer-platform/contracts';
import type { Admin, Consumer } from '@platformatic/kafka';

import { hasAnswer } from './kafka-errors';
import { clientOptions } from './kafka-settings';
import type { LogRecord, PartitionLog, Slice } from './log-reader';

type Kafka = typeof import('@platformatic/kafka');
type FetchResponse = Awaited<ReturnType<Consumer['fetch']>>;

/** Loaded on first use: it is large, and most windows never open a broker. */
export const loadKafka = (): Promise<Kafka> => import('@platformatic/kafka');

// Attributes of a batch of records.
const LOG_APPEND_TIME = 1 << 3;
const CONTROL = 1 << 5;
const MAX_WAIT_MS = 500;
const PARTITION_BYTES = 1024 * 1024;
const RESPONSE_BYTES = 16 * 1024 * 1024;

const EARLIEST = -2n;
const LATEST = -1n;

/** Runs with an admin client that is closed afterwards. */
export async function withAdmin<T>(settings: KafkaSettings, secrets: MessagingSecrets, run: (admin: Admin, kafka: Kafka) => Promise<T>): Promise<T> {
  const options = clientOptions(settings, secrets);
  const kafka = await loadKafka();
  const admin = new kafka.Admin(options);
  try {
    return await run(admin, kafka);
  } finally {
    await admin.close().catch(() => undefined);
  }
}

/** Offsets of partitions: the first kept one, the end, or the first at or after a time. */
export async function listOffsets(
  admin: Admin,
  partitions: ReadonlyMap<string, number[]>,
  timestamp: bigint,
  /** Transactions that are not finished count, as they do for the brokers' own numbers. */
  uncommitted = false,
): Promise<Map<string, Map<number, bigint>>> {
  const topics = [...partitions].filter(([, list]) => list.length).map(([name, list]) => ({ name, partitions: list.map((partitionIndex) => ({ partitionIndex, timestamp })) }));
  if (!topics.length) return new Map();
  const listed = await admin.listOffsets({ topics, isolationLevel: uncommitted ? 0 : 1 });
  return new Map(listed.map((topic) => [topic.name, new Map(topic.partitions.map((item) => [item.partitionIndex, item.offset]))]));
}

export const firstOffsets = (admin: Admin, partitions: ReadonlyMap<string, number[]>) => listOffsets(admin, partitions, EARLIEST);
export const endOffsets = (admin: Admin, partitions: ReadonlyMap<string, number[]>, uncommitted = false) => listOffsets(admin, partitions, LATEST, uncommitted);

/**
 * Reads a topic's partitions directly. The client is a consumer only by name: it
 * never joins its group and never commits, so the broker does not even know the
 * group, and no application's position moves.
 */
export class TopicLog implements PartitionLog {
  private constructor(
    private readonly consumer: Consumer,
    readonly topic: string,
  ) {}

  static async open(settings: KafkaSettings, secrets: MessagingSecrets, topic: string): Promise<TopicLog> {
    const options = clientOptions(settings, secrets);
    const kafka = await loadKafka();
    const consumer = new kafka.Consumer({ ...options, groupId: 'tiger-developer-platform', autocommit: false });
    consumer.topics.track(topic);
    return new TopicLog(consumer, topic);
  }

  async close(): Promise<void> {
    await this.consumer.close(true).catch(() => undefined);
  }

  async fetch(from: ReadonlyMap<number, bigint>): Promise<Map<number, Slice>> {
    const metadata = await this.consumer.metadata({ topics: [this.topic] });
    const topic = metadata.topics.get(this.topic);
    const nodes = new Map<number, Array<[partition: number, offset: bigint]>>();
    for (const [partition, offset] of from) {
      const leader = topic?.partitions[partition]?.leader ?? -1;
      if (!metadata.brokers.has(leader)) throw new Error(`Partition ${partition} has no leader now.`);
      nodes.set(leader, [...(nodes.get(leader) ?? []), [partition, offset]]);
    }
    const slices = new Map<number, Slice>();
    await Promise.all(
      [...nodes].map(async ([node, partitions]) => {
        try {
          const response = await this.consumer.fetch({
            node,
            maxWaitTime: MAX_WAIT_MS,
            minBytes: 1,
            maxBytes: RESPONSE_BYTES,
            topics: [{ topicId: topic!.id, partitions: partitions.map(([partition, fetchOffset]) => ({ partition, fetchOffset, currentLeaderEpoch: -1, lastFetchedEpoch: -1, partitionMaxBytes: PARTITION_BYTES })) }],
          });
          for (const [partition, slice] of toSlices(response)) slices.set(partition, slice);
        } catch (error) {
          if (!hasAnswer(error, 'OFFSET_OUT_OF_RANGE')) throw error;
          // The retention deleted messages meanwhile: go on with the first one that is left.
          const first = (await this.consumer.listOffsets({ topics: [this.topic], partitions: { [this.topic]: partitions.map(([partition]) => partition) }, timestamp: EARLIEST })).get(this.topic);
          for (const [partition, offset] of partitions) {
            const earliest = first?.[partition] ?? offset;
            slices.set(partition, { records: [], next: earliest > offset ? earliest : offset });
          }
        }
      }),
    );
    return slices;
  }
}

function toSlices(response: FetchResponse): Map<number, Slice> {
  const slices = new Map<number, Slice>();
  for (const { partitions } of response.responses) {
    for (const { partitionIndex, records: batches } of partitions) {
      const records: LogRecord[] = [];
      let next = 0n;
      for (const batch of batches ?? []) {
        // Also counts records that compaction or a cancelled transaction took out.
        next = batch.firstOffset + BigInt(batch.lastOffsetDelta) + 1n;
        // Marks of transactions, which applications do not see.
        if (batch.attributes & CONTROL) continue;
        for (const record of batch.records) {
          records.push({
            partition: partitionIndex,
            offset: batch.firstOffset + BigInt(record.offsetDelta),
            timestamp: Number(batch.attributes & LOG_APPEND_TIME ? batch.maxTimestamp : batch.firstTimestamp + record.timestampDelta),
            key: record.key,
            value: record.value,
            headers: record.headers,
          });
        }
      }
      slices.set(partitionIndex, { records, next });
    }
  }
  return slices;
}
