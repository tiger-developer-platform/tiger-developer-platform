import { BadRequestException } from '@nestjs/common';
import type { KafkaSettings } from '@tiger-developer-platform/contracts';

import { readableError } from './kafka-errors';
import { parseNewTopic } from './new-topic';
import { clientOptions, parseKafkaSettings } from './kafka-settings';
import { decodeCursor, encodeCursor, type LogRecord, type PartitionLog, type Position, readLog, type Slice } from './log-reader';

/** Partitions in memory; a fetch gives at most `batch` messages of each. */
class FakeLog implements PartitionLog {
  constructor(
    private readonly partitions: Map<number, LogRecord[]>,
    private readonly batch = 7,
  ) {}

  fetch(from: ReadonlyMap<number, bigint>): Promise<Map<number, Slice>> {
    const slices = new Map<number, Slice>();
    for (const [partition, offset] of from) {
      const records = this.partitions.get(partition)!.filter((record) => record.offset >= offset).slice(0, this.batch);
      slices.set(partition, { records, next: records.length ? records.at(-1)!.offset + 1n : offset });
    }
    return Promise.resolve(slices);
  }
}

const record = (partition: number, offset: number, timestamp: number): LogRecord => ({ partition, offset: BigInt(offset), timestamp, key: null, value: Buffer.from(`${partition}:${offset}`), headers: [] });
const options = { limit: 10, filter: null, convert: (item: LogRecord) => `${item.partition}:${item.offset}`, signal: new AbortController().signal };

describe('Reading a log', () => {
  // Three partitions of different length; the time says the order over all of them.
  const partitions = new Map<number, LogRecord[]>([0, 1, 2].map((partition) => [partition, []]));
  for (let time = 0; time < 400; time += 1) {
    const list = partitions.get(time % 7 === 0 ? 2 : time % 2)!;
    list.push(record(time % 7 === 0 ? 2 : time % 2, list.length, time));
  }
  const inOrder = [...partitions.values()].flat().sort((a, b) => a.timestamp - b.timestamp).map(options.convert);
  const whole = (direction: Position['direction']): Position => ({ direction, ranges: new Map([...partitions].map(([partition, list]) => [partition, { low: 0n, high: BigInt(list.length) }])) });

  it.each(['oldest', 'newest'] as const)('gives every message once, page by page, %s first', async (direction) => {
    const found: string[] = [];
    let position: Position | null = whole(direction);
    while (position) {
      const page: Awaited<ReturnType<typeof readLog<string>>> = await readLog(new FakeLog(partitions), position, { ...options, limit: 23 });
      found.push(...page.items);
      position = page.rest && decodeCursor(encodeCursor(page.rest));
    }
    expect(found).toEqual(direction === 'oldest' ? inOrder : [...inOrder].reverse());
  });

  it('searches on until there are enough, and counts what it looked at', async () => {
    const result = await readLog(new FakeLog(partitions), whole('newest'), { ...options, filter: { text: '2:3', in: 'value' } });
    expect(result.items).toEqual(inOrder.filter((text) => text.includes('2:3')).reverse().slice(0, 10));
    expect((await readLog(new FakeLog(partitions), whole('oldest'), { ...options, filter: { text: 'none', in: 'any' } })).scanned).toBe(400);
  });

  it('gets past offsets that do not exist any more', async () => {
    // Compaction leaves gaps, and the last offsets can belong to nothing at all.
    const log = new FakeLog(new Map([[0, [record(0, 3, 1), record(0, 90, 2)]]]));
    const result = await readLog(log, { direction: 'newest', ranges: new Map([[0, { low: 0n, high: 120n }]]) }, options);
    expect(result).toMatchObject({ items: ['0:90', '0:3'], rest: null, unfinished: false });
  });

  it('stops when the time is over and can go on from there', async () => {
    const result = await readLog(new FakeLog(partitions), whole('oldest'), { ...options, budgetMs: -1 });
    expect(result).toMatchObject({ items: [], unfinished: true });
    expect(result.rest).toEqual(whole('oldest'));
  });

  it('refuses a cursor that is not its own', () => {
    for (const cursor of ['', 'abc', Buffer.from('["sideways",[]]').toString('base64url')]) expect(() => decodeCursor(cursor)).toThrow(BadRequestException);
  });
});

describe('Kafka settings', () => {
  const settings = (more: object = {}) => parseKafkaSettings({ brokers: ['kafka.test:9092'], ...more });

  it('reads broker addresses', () => {
    expect(settings({ brokers: [' a.test ', 'SASL_SSL://b.test:9094', '[::1]:9095', ''] }).brokers).toEqual(['a.test:9092', 'b.test:9094', '[::1]:9095']);
    for (const broker of ['a b:1', 'a:99999', 'a:0', 'http://a/b', '::1']) expect(() => settings({ brokers: [broker] })).toThrow('is not a broker address');
    expect(() => settings({ brokers: [] })).toThrow('at least one broker');
  });

  it('checks the certificate unless that was turned off, and the rest of the input', () => {
    expect(settings()).toMatchObject({ tls: false, verifyCertificate: true, signIn: 'none' });
    expect(() => settings({ signIn: 'plain' })).toThrow('Enter the user name.');
    expect(() => settings({ signIn: 'magic' })).toThrow('Unknown sign-in method.');
    expect(() => settings({ ca: 'not a certificate' })).toThrow('CA certificate is not a PEM certificate');
  });

  it('makes the options of the client', () => {
    expect(clientOptions(settings({ brokers: ['[::1]:9095'] }), { password: 'unused' })).toMatchObject({ bootstrapBrokers: [{ host: '::1', port: 9095 }] });
    expect(clientOptions(settings(), {})).not.toHaveProperty('tls');
    const secure = clientOptions(settings({ tls: true, signIn: 'scram-sha-512', username: 'u' }), { password: 'p' });
    expect(secure).toMatchObject({ tls: { rejectUnauthorized: true }, sasl: { mechanism: 'SCRAM-SHA-512', username: 'u', password: 'p' } });
  });
});

describe('New topics', () => {
  const topic = (more: object = {}) => parseNewTopic({ name: 'orders', partitions: null, replicas: null, properties: [], ...more });

  it('leaves to the broker what was not chosen', () => {
    expect(topic()).toEqual({ name: 'orders', configs: [] });
    expect(topic({ partitions: 3, replicas: 1, properties: [{ name: ' retention.ms ', value: ' -1 ' }] })).toEqual({ name: 'orders', partitions: 3, replicas: 1, configs: [{ name: 'retention.ms', value: '-1' }] });
  });

  it('refuses names that Kafka does not allow, and settings given twice', () => {
    for (const name of ['', '.', '..', 'a b', 'sipariş', 'a/b', 'a\n', 'x'.repeat(250)]) expect(() => topic({ name })).toThrow('A topic name has');
    expect(() => topic({ properties: [{ name: 'a=b', value: '' }] })).toThrow('not the name');
    expect(() => topic({ properties: [{ name: 'a', value: '1' }, { name: 'a ', value: '2' }] })).toThrow('twice');
  });
});

describe('Kafka errors', () => {
  const target = { name: 'Orders', settings: { tls: false } as KafkaSettings, secrets: {} };
  const message = (error: unknown) => readableError(error, target).message;
  const coded = (text: string, more: object) => Object.assign(new Error(text), more);

  it('finds the reason inside other errors', () => {
    const refused = coded('connect ECONNREFUSED 127.0.0.1:1', { code: 'ECONNREFUSED' });
    expect(message(coded('Cannot connect.', { code: 'PLT_KFK_NETWORK', cause: new AggregateError([refused], 'all failed') }))).toContain('"Orders" could not be reached: connect ECONNREFUSED 127.0.0.1:1.');
    expect(message(coded('x', { errors: [coded('y', { apiId: 'UNKNOWN_TOPIC_OR_PARTITION' })] }))).toContain('does not exist');
    expect(message(coded('x', { errors: [coded('y', { apiId: 'INVALID_CONFIG', serverErrorMessage: 'Unknown topic config name: a' })] }))).toBe('The broker refused it: Unknown topic config name: a');
    expect(message(coded('x', { code: 'PLT_KFK_AUTHENTICATION' }))).toContain('whether the broker needs TLS');
    expect(message(coded('x', { cause: coded('self-signed certificate', { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' }) }))).toContain('not trusted');
  });

  it('survives errors that contain each other, and keeps its own', () => {
    const loop = coded('loop', {});
    loop.cause = loop;
    expect(message(loop)).toBe('loop');
    const own = new BadRequestException('mine');
    expect(readableError(own, target)).toBe(own);
  });
});
