import type { Admin } from '@platformatic/kafka';
import type { MessagingGroup, MessagingGroupPosition } from '@tiger-developer-platform/contracts';

import { endOffsets } from './kafka-client';

const GROUP_KEY = 0;

interface Members {
  count: number;
  /** Client id of the member that has the partition, by "topic:partition". */
  owners: Map<string, string>;
}

const keyOf = (topic: string, partition: number) => `${topic}:${partition}`;

/** The groups with their positions, or only those that read `destination`. */
export async function readGroups(admin: Admin, destination?: string): Promise<MessagingGroup[]> {
  // Without types only the old kind is listed. Share groups keep no offsets of this kind.
  const listed = [...(await admin.listGroups({ types: [] })).values()].filter((group) => !group.protocolType || group.protocolType === 'consumer' || group.protocolType === 'share');
  const ids = listed.filter((group) => group.groupType !== 'share').map((group) => group.id);
  const newProtocol = listed.filter((group) => group.groupType === 'consumer').map((group) => group.id);
  const [committed, members] = await Promise.all([committedOffsets(admin, ids), groupMembers(admin, ids.filter((id) => !newProtocol.includes(id)), newProtocol)]);
  const ends = await endsOf(admin, committed, destination);

  const groups = listed.map((group): MessagingGroup => {
    const offsets = committed.get(group.id);
    const member = members.get(group.id);
    const positions: MessagingGroupPosition[] = [];
    for (const [topic, partitions] of offsets ?? []) {
      if (destination !== undefined && topic !== destination) continue;
      for (const [partition, offset] of partitions) {
        const end = ends.get(topic)?.get(partition) ?? null;
        positions.push({
          destination: topic,
          partition,
          offset: String(offset),
          end: end?.toString() ?? null,
          lag: end === null ? null : Number(end > offset ? end - offset : 0n),
          member: member?.owners.get(keyOf(topic, partition)) ?? null,
        });
      }
    }
    positions.sort((a, b) => a.destination.localeCompare(b.destination) || a.partition - b.partition);
    return {
      id: group.id,
      state: group.state,
      members: member?.count ?? null,
      lag: offsets && !positions.some((position) => position.lag === null) ? positions.reduce((sum, { lag }) => sum + (lag ?? 0), 0) : null,
      positions,
    };
  });
  return groups.filter((group) => destination === undefined || group.positions.length > 0).sort((a, b) => a.id.localeCompare(b.id));
}

type Offsets = Map<string, Map<number, bigint>>;

/** Committed offsets by group. A group the user may not see is left out. */
async function committedOffsets(admin: Admin, ids: string[]): Promise<Map<string, Offsets>> {
  if (!ids.length) return new Map();
  const ask = (groups: string[]) => admin.listConsumerGroupOffsets({ groups });
  const answers = await ask(ids).catch(async (error: unknown) => {
    if (ids.length === 1) return [];
    const each = await Promise.allSettled(ids.map((id) => ask([id])));
    if (each.every((answer) => answer.status === 'rejected')) throw error;
    return each.flatMap((answer) => (answer.status === 'fulfilled' ? answer.value : []));
  });
  return new Map(
    answers.map(({ groupId, topics }) => [
      groupId,
      new Map(
        topics.map((topic) => [
          topic.name,
          // -1: the group reads the partition but has not committed yet.
          new Map(topic.partitions.filter((partition) => partition.committedOffset >= 0n).map((partition) => [partition.partitionIndex, partition.committedOffset])),
        ]),
      ),
    ]),
  );
}

async function endsOf(admin: Admin, committed: Map<string, Offsets>, destination?: string): Promise<Offsets> {
  const names = new Set([...committed.values()].flatMap((topics) => [...topics.keys()]));
  // A group can have offsets of topics that were deleted.
  const existing = await admin.listTopics();
  const topics = existing.filter((name) => names.has(name) && (destination === undefined || name === destination));
  if (!topics.length) return new Map();
  const metadata = await admin.metadata({ topics: [...topics] });
  const partitions = new Map(topics.map((name) => [name, (metadata.topics.get(name)?.partitions ?? []).flatMap((partition, index) => (partition.leader < 0 ? [] : [index]))]));
  return endOffsets(admin, partitions, true).catch(() => new Map());
}

/** Members are extra information: what cannot be read is left out. */
async function groupMembers(admin: Admin, classic: string[], consumer: string[]): Promise<Map<string, Members>> {
  const found = new Map<string, Members>();
  const ofClassic = async () => {
    if (!classic.length) return;
    for (const group of (await admin.describeGroups({ groups: classic })).values()) {
      const owners = new Map<string, string>();
      for (const member of group.members.values()) {
        for (const { topic, partitions } of member.assignments?.values() ?? []) for (const partition of partitions) owners.set(keyOf(topic, partition), member.clientId);
      }
      found.set(group.id, { count: group.members.size, owners });
    }
  };
  // Groups of the protocol that came with Kafka 4 have a question of their own.
  const ofConsumer = async () => {
    if (!consumer.length) return;
    const { consumerGroupDescribeV0 } = await import('@platformatic/kafka/apis');
    const coordinators = await admin.findCoordinator({ keyType: GROUP_KEY, keys: consumer });
    const connections = await admin.connectToBrokers([...new Set(coordinators.map((coordinator) => coordinator.nodeId))]);
    for (const [node, connection] of connections) {
      const ids = coordinators.filter((coordinator) => coordinator.nodeId === node).map((coordinator) => coordinator.key);
      const { groups } = await consumerGroupDescribeV0.api.async(connection, ids, false);
      for (const group of groups) {
        const owners = new Map<string, string>();
        for (const member of group.members) {
          for (const { topicName, partitions } of member.assignment.topicPartitions) for (const partition of partitions) owners.set(keyOf(topicName, partition), member.clientId);
        }
        found.set(group.groupId, { count: group.members.length, owners });
      }
    }
  };
  await Promise.allSettled([ofClassic(), ofConsumer()]);
  return found;
}
