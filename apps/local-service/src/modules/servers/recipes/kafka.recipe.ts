import type { ServerLogLevel } from '@tiger-developer-platform/contracts';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { locateJava } from '../../../core/java-runtime';
import type { ReadText, ServerArtifact, ServerCommand, ServerCompanion, ServerContext, ServerRecipe } from '../server-recipe';
import { compareVersions, newestFirst } from '../../../core/software/versions';

const CURRENT = 'https://downloads.apache.org/kafka/';
/** Has every version, but is slower. */
const ARCHIVE = 'https://archive.apache.org/dist/kafka/';
const OLDEST = '2.0.0';
/** The first one that is published for the Scala version below. */
const OLDEST_DOWNLOAD = '2.4.0';
/** The ZooKeeper client of older ones cannot connect with Java 14 and later. */
const FIRST_FOR_JAVA_21 = '2.4.0';
/** The first one that can do without ZooKeeper in production. */
const FIRST_KRAFT = '3.3.0';
const SCALA = '2.13';
/** After a crash, ZooKeeper takes the broker for alive this long, and refuses it a second time. */
const ZOOKEEPER_SESSION_MS = 6000;
const windows = process.platform === 'win32';

/**
 * One Kafka broker. From 3.3 on it is its own controller (KRaft), which is one process; the
 * versions before that need a ZooKeeper, which comes with them and runs next to the broker.
 */
export const kafkaRecipe: ServerRecipe = {
  product: {
    id: 'kafka',
    name: 'Apache Kafka',
    description: 'Message broker. One broker, run with the Java that comes with the app. Versions before 3.3 get the ZooKeeper they need.',
    source: 'apache.org, checked with the SHA-512 checksum published there',
    archives: `Choose a binary archive of Kafka ${OLDEST} or later from kafka.apache.org, such as kafka_${SCALA}-4.2.0.tgz.`,
    installations: 'Choose the folder that has "bin" and "libs" in it.',
    note: windows ? 'Kafka is not made for Windows and can stop when it deletes old messages. So on Windows messages are kept for ever unless you change it, and compacted topics are not cleaned up. Deleting a topic can still stop it.' : null,
    fields: [
      { name: 'partitions', label: 'Partitions of new topics', kind: 'number', default: 1, min: 1, max: 1000 },
      { name: 'retentionHours', label: 'Keep messages for', hint: '0 keeps them for ever. 168 hours are a week.', kind: 'number', default: windows ? 0 : 168, min: 0, max: 87_600, unit: 'hours' },
      { name: 'heap', label: 'Memory for Java', hint: 'The most it may use for its objects; the process needs some more.', kind: 'number', default: 512, min: 256, max: 65_536, unit: 'MB' },
      { name: 'autoCreate', label: 'Create topics when they are first used', kind: 'toggle', default: true },
      { name: 'java', label: 'Folder of another Java', hint: 'Empty: the one of the app, Java 21. Kafka before 2.4 needs an older one, such as Java 8 or 11.', kind: 'text', default: '', maxLength: 1000, required: false },
    ],
    extra: { label: 'More configuration', hint: 'Lines for server.properties; they win over the settings above. Used from the next start on.', placeholder: 'message.max.bytes=2000000' },
  },
  defaultPort: 9092,
  reserved: ['process.roles', 'node.id', 'broker.id', 'log.dir', 'log.dirs', 'metadata.log.dir', 'zookeeper.connect', 'controller.quorum.voters', 'controller.quorum.bootstrap.servers', 'controller.listener.names'],
  stopSignal: 'SIGTERM',

  async versions(read: ReadText) {
    const pages = await Promise.allSettled([read(ARCHIVE), read(CURRENT)]);
    const found = pages.flatMap((page) => (page.status === 'fulfilled' ? [...page.value.matchAll(/href="(\d+\.\d+\.\d+)\/"/g)].map((match) => match[1]) : []));
    if (!found.length) throw pages[0].status === 'rejected' ? pages[0].reason : new Error('apache.org gave no list of versions.');
    return newestFirst(found).filter((version) => compareVersions(version, OLDEST_DOWNLOAD) >= 0);
  },

  async artifact(version, read): Promise<ServerArtifact> {
    const file = `kafka_${SCALA}-${version}.tgz`;
    const at = (base: string) => `${base}${version}/${file}`;
    const text = await read(`${at(CURRENT)}.sha512`).catch(() => read(`${at(ARCHIVE)}.sha512`));
    return { url: at(CURRENT), fallbackUrl: at(ARCHIVE), file, checksum: { algorithm: 'sha512', value: readChecksum(text, file) } };
  },

  inspect(home) {
    const libs = path.join(home, 'libs');
    const version = fs.existsSync(libs) ? fs.readdirSync(libs).map((name) => /^kafka-clients-(\d+\.\d+\.\d+)\.jar$/.exec(name)?.[1]).find(Boolean) : undefined;
    if (!version || !fs.existsSync(path.join(home, 'bin'))) return Promise.resolve(null);
    if (compareVersions(version, OLDEST) < 0) return Promise.reject(new Error(`This is Kafka ${version}; the app can run ${OLDEST} and later.`));
    return Promise.resolve(version);
  },

  async prepare(context) {
    const { directory, settings, port } = context;
    if (compareVersions(context.version, FIRST_FOR_JAVA_21) < 0 && !settings.java) throw new Error(`Kafka ${context.version} does not run with Java 21, which comes with the app. Give the folder of an older Java, such as 8 or 11, in the settings of this server.`);
    const data = path.join(directory, 'data');
    const withZooKeeper = compareVersions(context.version, FIRST_KRAFT) < 0;
    const meta = path.join(data, 'meta.properties');
    const isNew = !fs.existsSync(meta);
    // An installation of the user can have been replaced by another version.
    if (!isNew && withZooKeeper !== /^broker\.id=/m.test(fs.readFileSync(meta, 'utf8'))) throw new Error(`The data of this server was made by a Kafka that runs ${withZooKeeper ? 'without' : 'with'} ZooKeeper, and Kafka ${context.version} cannot use it. Create a new server for this version.`);
    fs.mkdirSync(data, { recursive: true });
    const secondPort = await context.freePort();
    fs.writeFileSync(
      configFile(context),
      toProperties(
        {
          ...(withZooKeeper
            ? { 'broker.id': 1, 'zookeeper.connect': `127.0.0.1:${secondPort}`, 'zookeeper.session.timeout.ms': ZOOKEEPER_SESSION_MS, 'zookeeper.connection.timeout.ms': 30_000, listeners: `PLAINTEXT://127.0.0.1:${port}` }
            : {
                'process.roles': 'broker,controller',
                'node.id': 1,
                'controller.quorum.voters': `1@127.0.0.1:${secondPort}`,
                'controller.listener.names': 'CONTROLLER',
                listeners: `PLAINTEXT://127.0.0.1:${port},CONTROLLER://127.0.0.1:${secondPort}`,
                'listener.security.protocol.map': 'PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT',
                'inter.broker.listener.name': 'PLAINTEXT',
                'share.coordinator.state.topic.replication.factor': 1,
                'share.coordinator.state.topic.min.isr': 1,
              }),
          'advertised.listeners': `PLAINTEXT://127.0.0.1:${port}`,
          'log.dirs': data,
          'num.partitions': settings.partitions as number,
          'auto.create.topics.enable': settings.autoCreate as boolean,
          'log.retention.ms': settings.retentionHours === 0 ? -1 : (settings.retentionHours as number) * 3_600_000,
          // Files that are in use cannot be renamed there, which would stop the broker.
          ...(windows ? { 'log.cleaner.enable': false } : {}),
          // There is only one broker to keep copies.
          'offsets.topic.replication.factor': 1,
          'transaction.state.log.replication.factor': 1,
          'transaction.state.log.min.isr': 1,
          'group.initial.rebalance.delay.ms': 0,
        },
        context.extra,
      ),
    );
    fs.writeFileSync(path.join(directory, 'log4j2.properties'), LOG4J2);
    fs.writeFileSync(path.join(directory, 'log4j.properties'), LOG4J1);
    if (withZooKeeper) return zooKeeper(context, secondPort, !isNew && !fs.existsSync(path.join(data, '.kafka_cleanshutdown')));
    if (isNew) {
      // The id only has to be a random one in Kafka's form.
      const cluster = `T${randomBytes(16).toString('base64url').slice(1)}`;
      await context.run({ ...java(context, mainClass(context.home, 'kafka-storage.sh', 'kafka.tools.StorageTool'), ['format', '--ignore-formatted', '-t', cluster, '-c', configFile(context)]) });
    }
  },

  command: (context) => java(context, mainClass(context.home, 'kafka-server-start.sh', 'kafka.Kafka'), [configFile(context)]),

  async ready({ version, port, signal }) {
    if (compareVersions(version, FIRST_KRAFT) >= 0) return true;
    // With ZooKeeper the port opens before the broker knows itself and its topics, which follow right after.
    if (!(await knownBrokers(port))) return false;
    await delay(300, undefined, { signal });
    return true;
  },

  levelOf: (line) => LEVELS[/^\[[\d-]+ [\d:,]+\] ([A-Z]+) /.exec(line)?.[1] ?? ''] ?? null,

  connection: ({ port }) => [{ label: 'Bootstrap server', value: `localhost:${port}` }],
};

const LEVELS: Record<string, ServerLogLevel> = { TRACE: 'debug', DEBUG: 'debug', INFO: 'info', WARN: 'warning', ERROR: 'error', FATAL: 'error' };

/** `crashed`: the broker did not end in an orderly way the last time. */
function zooKeeper(context: ServerContext, port: number, crashed: boolean): ServerCompanion {
  const folder = path.join(context.directory, 'zookeeper');
  const config = path.join(context.directory, 'zookeeper.properties');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(config, toProperties({ dataDir: folder, clientPort: port, clientPortAddress: '127.0.0.1', tickTime: 1000, maxClientCnxns: 0, 'admin.enableServer': false }, ''));
  return {
    name: 'ZooKeeper',
    command: java({ ...context, settings: { ...context.settings, heap: 256 } }, 'org.apache.zookeeper.server.quorum.QuorumPeerMain', [config]),
    port,
    ...(crashed ? { settled: () => delay(ZOOKEEPER_SESSION_MS + 2000, undefined, { signal: context.signal }) } : {}),
  };
}

/** How many brokers the one at this port knows of: a metadata request (version 1) for all topics. */
function knownBrokers(port: number): Promise<number> {
  const request = Buffer.alloc(18);
  request.writeInt32BE(14, 0);
  request.writeInt16BE(3, 4);
  request.writeInt16BE(1, 6);
  // No client id, and null for the topics.
  request.writeInt16BE(-1, 12);
  request.writeInt32BE(-1, 14);
  return new Promise((resolve) => {
    let answer = Buffer.alloc(0);
    const socket = net.connect({ host: '127.0.0.1', port, timeout: 3000 }, () => socket.write(request));
    const end = (count: number) => {
      socket.destroy();
      resolve(count);
    };
    socket.on('data', (data) => {
      answer = Buffer.concat([answer, data]);
      if (answer.length >= 12) end(answer.readInt32BE(8));
    });
    socket.on('error', () => end(0));
    socket.on('timeout', () => end(0));
    socket.on('close', () => end(0));
  });
}

const configFile = ({ directory }: ServerContext) => path.join(directory, 'server.properties');

function java({ home, directory, settings }: ServerContext, main: string, args: string[]): ServerCommand {
  const heap = settings.heap as number;
  return {
    file: javaProgram(settings.java as string),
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

/** The Java in a folder of the user: an installation, its `bin`, or a .jdk bundle of macOS. */
function javaProgram(folder: string): string {
  if (!folder) return locateJava();
  const name = windows ? 'java.exe' : 'java';
  const found = [['bin'], [], ['Contents', 'Home', 'bin']].map((parts) => path.join(folder, ...parts, name)).find((file) => path.isAbsolute(file) && fs.statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!found) throw new Error(`There is no Java in ${folder}. Choose the folder that has "bin" in it, or leave the setting empty.`);
  return found;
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
