import type { ServerLogLevel } from '@tiger-developer-platform/contracts';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { locateJava } from '../../../core/java-runtime';
import type { ReadText, ServerArtifact, ServerCommand, ServerContext, ServerRecipe } from '../server-recipe';
import { compareVersions, newestFirst } from '../versions';

const CURRENT = 'https://downloads.apache.org/kafka/';
/** Has every version, but is slower. */
const ARCHIVE = 'https://archive.apache.org/dist/kafka/';
/** The first one made for Java 21, which comes with the app. */
const OLDEST = '3.7.0';
const SCALA = '2.13';
const windows = process.platform === 'win32';

/** Kafka brokers that are their own controller (KRaft): one process, no ZooKeeper. */
export const kafkaRecipe: ServerRecipe = {
  product: {
    id: 'kafka',
    name: 'Apache Kafka',
    description: 'Message broker. One broker without ZooKeeper, run with the Java that comes with the app.',
    source: 'apache.org, checked with the SHA-512 checksum published there',
    archives: `Choose a binary archive of Kafka ${OLDEST} or later from kafka.apache.org, such as kafka_${SCALA}-4.2.0.tgz.`,
    note: windows ? 'Kafka is not made for Windows and can stop when it deletes old messages. So on Windows messages are kept for ever unless you change it, and compacted topics are not cleaned up. Deleting a topic can still stop it.' : null,
    fields: [
      { name: 'partitions', label: 'Partitions of new topics', kind: 'number', default: 1, min: 1, max: 1000 },
      { name: 'retentionHours', label: 'Keep messages for', hint: '0 keeps them for ever. 168 hours are a week.', kind: 'number', default: windows ? 0 : 168, min: 0, max: 87_600, unit: 'hours' },
      { name: 'heap', label: 'Memory for Java', hint: 'The most it may use for its objects; the process needs some more.', kind: 'number', default: 512, min: 256, max: 65_536, unit: 'MB' },
      { name: 'autoCreate', label: 'Create topics when they are first used', kind: 'toggle', default: true },
    ],
    extra: { label: 'More configuration', hint: 'Lines for server.properties; they win over the settings above. Used from the next start on.', placeholder: 'message.max.bytes=2000000' },
  },
  defaultPort: 9092,
  reserved: ['process.roles', 'node.id', 'broker.id', 'log.dir', 'log.dirs', 'metadata.log.dir', 'controller.quorum.voters', 'controller.quorum.bootstrap.servers', 'controller.listener.names'],
  stopSignal: 'SIGTERM',

  async versions(read: ReadText) {
    const pages = await Promise.allSettled([read(ARCHIVE), read(CURRENT)]);
    const found = pages.flatMap((page) => (page.status === 'fulfilled' ? [...page.value.matchAll(/href="(\d+\.\d+\.\d+)\/"/g)].map((match) => match[1]) : []));
    if (!found.length) throw pages[0].status === 'rejected' ? pages[0].reason : new Error('apache.org gave no list of versions.');
    return newestFirst(found).filter((version) => compareVersions(version, OLDEST) >= 0);
  },

  async artifact(version, read): Promise<ServerArtifact> {
    const file = `kafka_${SCALA}-${version}.tgz`;
    const at = (base: string) => `${base}${version}/${file}`;
    const text = await read(`${at(CURRENT)}.sha512`).catch(() => read(`${at(ARCHIVE)}.sha512`));
    return { url: at(CURRENT), fallbackUrl: at(ARCHIVE), file, checksum: { algorithm: 'sha512', value: readChecksum(text, file) } };
  },

  inspect(home) {
    const libs = path.join(home, 'libs');
    const jar = fs.existsSync(libs) ? fs.readdirSync(libs).map((name) => /^kafka-clients-(\d+\.\d+\.\d+)\.jar$/.exec(name)?.[1]).find(Boolean) : undefined;
    if (!jar || !fs.existsSync(path.join(home, 'bin'))) return Promise.resolve(null);
    if (compareVersions(jar, OLDEST) < 0) return Promise.reject(new Error(`This is Kafka ${jar}; the app can run ${OLDEST} and later.`));
    return Promise.resolve(jar);
  },

  async prepare(context) {
    const { directory, settings, port } = context;
    fs.mkdirSync(path.join(directory, 'data'), { recursive: true });
    const controllerPort = await context.freePort();
    fs.writeFileSync(
      configFile(context),
      toProperties(
        {
          'process.roles': 'broker,controller',
          'node.id': 1,
          'controller.quorum.voters': `1@127.0.0.1:${controllerPort}`,
          'controller.listener.names': 'CONTROLLER',
          listeners: `PLAINTEXT://127.0.0.1:${port},CONTROLLER://127.0.0.1:${controllerPort}`,
          'advertised.listeners': `PLAINTEXT://127.0.0.1:${port}`,
          'listener.security.protocol.map': 'PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT',
          'inter.broker.listener.name': 'PLAINTEXT',
          'log.dirs': path.join(directory, 'data'),
          'num.partitions': settings.partitions as number,
          'auto.create.topics.enable': settings.autoCreate as boolean,
          'log.retention.ms': settings.retentionHours === 0 ? -1 : (settings.retentionHours as number) * 3_600_000,
          // Files that are in use cannot be renamed there, which would stop the broker.
          ...(windows ? { 'log.cleaner.enable': false } : {}),
          // There is only one broker to keep copies.
          'offsets.topic.replication.factor': 1,
          'transaction.state.log.replication.factor': 1,
          'transaction.state.log.min.isr': 1,
          'share.coordinator.state.topic.replication.factor': 1,
          'share.coordinator.state.topic.min.isr': 1,
          'group.initial.rebalance.delay.ms': 0,
        },
        context.extra,
      ),
    );
    fs.writeFileSync(path.join(directory, 'log4j2.properties'), LOG4J2);
    fs.writeFileSync(path.join(directory, 'log4j.properties'), LOG4J1);
    if (!fs.existsSync(path.join(directory, 'data', 'meta.properties'))) {
      // The id only has to be a random one in Kafka's form.
      const cluster = `T${randomBytes(16).toString('base64url').slice(1)}`;
      await context.run({ ...java(context, mainClass(context.home, 'kafka-storage.sh', 'kafka.tools.StorageTool'), ['format', '--ignore-formatted', '-t', cluster, '-c', configFile(context)]) });
    }
  },

  command: (context) => java(context, mainClass(context.home, 'kafka-server-start.sh', 'kafka.Kafka'), [configFile(context)]),

  levelOf: (line) => LEVELS[/^\[[\d-]+ [\d:,]+\] ([A-Z]+) /.exec(line)?.[1] ?? ''] ?? null,

  connection: ({ port }) => [{ label: 'Bootstrap server', value: `localhost:${port}` }],
};

const LEVELS: Record<string, ServerLogLevel> = { TRACE: 'debug', DEBUG: 'debug', INFO: 'info', WARN: 'warning', ERROR: 'error', FATAL: 'error' };

const configFile = ({ directory }: ServerContext) => path.join(directory, 'server.properties');

function java({ home, directory, settings }: ServerContext, main: string, args: string[]): ServerCommand {
  const heap = settings.heap as number;
  return {
    file: locateJava(),
    args: [
      `-Xmx${heap}m`,
      `-Xms${Math.min(heap, 256)}m`,
      '-XX:+UseG1GC',
      '-XX:+ExitOnOutOfMemoryError',
      '-Djava.awt.headless=true',
      '-Dfile.encoding=UTF-8',
      '-Dstdout.encoding=UTF-8',
      '-Dstderr.encoding=UTF-8',
      // In Turkish, for example, "i" has another capital letter, and names written in code are not found.
      '-Duser.language=en',
      '-Duser.country=US',
      `-Dkafka.logs.dir=${directory}`,
      // Kafka 4 logs with Log4j 2, the versions before it with Log4j 1. Each reads only its own.
      `-Dlog4j2.configurationFile=${pathToFileURL(path.join(directory, 'log4j2.properties')).href}`,
      `-Dlog4j.configuration=${pathToFileURL(path.join(directory, 'log4j.properties')).href}`,
      '-cp',
      path.join(home, 'libs', '*'),
      main,
      ...args,
    ],
    cwd: directory,
  };
}

/** The scripts are not used, as they need a shell, but they tell the name of the class. */
function mainClass(home: string, script: string, usual: string): string {
  const file = path.join(home, 'bin', script);
  return (fs.existsSync(file) && /\s((?:[a-z]+\.)+[A-Z]\w*)\s+"\$@"/.exec(fs.readFileSync(file, 'utf8'))?.[1]) || usual;
}

/** "file: ABCD 1234 …" on several lines, or "abcd1234…  file". */
export function readChecksum(text: string, file: string): string {
  const value = text.replace(file, '').replace(/[\s:*]/g, '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(value)) throw new Error(`The checksum of ${file} at apache.org could not be read.`);
  return value;
}

/** Java reads these files as Latin-1, with a backslash as the start of an escape. */
const escapeCharacters = (text: string) => text.replace(/[^\n\r\t\u0020-\u007e]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`);

export const toProperties = (values: Record<string, string | number | boolean>, extra: string) =>
  [
    '# Written by the app at every start. Change the settings of the server there.',
    ...Object.entries(values).map(([name, value]) => `${name}=${escapeCharacters(String(value).replace(/\\/g, '\\\\'))}`),
    '',
    escapeCharacters(extra),
    '',
  ].join('\n');

const LOG4J2 = `status=error
appender.console.type=Console
appender.console.name=console
appender.console.layout.type=PatternLayout
appender.console.layout.pattern=[%d] %p %m (%c)%n
rootLogger.level=info
rootLogger.appenderRef.console.ref=console
`;
const LOG4J1 = `log4j.rootLogger=INFO, console
log4j.appender.console=org.apache.log4j.ConsoleAppender
log4j.appender.console.layout=org.apache.log4j.PatternLayout
log4j.appender.console.layout.ConversionPattern=[%d] %p %m (%c)%n
`;
