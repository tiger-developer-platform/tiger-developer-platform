import type { ServerLogLevel } from '@tiger-developer-platform/contracts';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { removeFolder } from '../../../core/software/software-store';
import type { ReadText, ServerArtifact, ServerContext, ServerRecipe } from '../server-recipe';
import { compareVersions, newestFirst } from '../../../core/software/versions';

/** PostgreSQL itself publishes only its source code and installers; these are built from that source. */
const PROJECT = 'theseus-rs/postgresql-binaries';
const OLDEST = '14.0';

const TARGETS: Record<string, string> = {
  'darwin-arm64': 'aarch64-apple-darwin',
  'darwin-x64': 'x86_64-apple-darwin',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
};

/** Tags have a third number, which counts the builds of a version. */
const readTags = async (read: ReadText): Promise<string[]> => {
  const tags: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const found = (JSON.parse(await read(`https://api.github.com/repos/${PROJECT}/tags?per_page=100&page=${page}`)) as Array<{ name: string }>).map(({ name }) => name);
    tags.push(...found);
    if (found.length < 100) break;
  }
  return newestFirst(tags.filter((tag) => /^\d+\.\d+\.\d+$/.test(tag) && compareVersions(tag, OLDEST) >= 0));
};
const versionOfTag = (tag: string) => tag.split('.').slice(0, 2).join('.');

export const postgresqlRecipe: ServerRecipe = {
  product: {
    id: 'postgresql',
    name: 'PostgreSQL',
    description: 'Relational database, with psql and the other tools of PostgreSQL.',
    source: `github.com/${PROJECT} (builds of the official source code by that project), checked with the SHA-256 checksum published there`,
    archives: 'Choose a binary archive of PostgreSQL 14 or later for this computer: one of EDB (enterprisedb.com, "binaries") or of github.com/theseus-rs/postgresql-binaries.',
    installations: 'Choose the folder that has "bin" in it, with postgres and initdb there.',
    dataNote: 'PostgreSQL reads only data of the same major version, such as 17 with 17.5.',
    note: null,
    fields: [
      { name: 'user', label: 'User name', kind: 'text', default: 'postgres', maxLength: 60, required: true, fixed: true },
      { name: 'password', label: 'Password', hint: 'Without one, every program on this computer can connect.', kind: 'secret', maxLength: 200, fixed: true },
      { name: 'maxConnections', label: 'Most connections at once', kind: 'number', default: 100, min: 5, max: 10_000 },
      { name: 'sharedBuffers', label: 'Shared buffers', hint: 'Memory in which tables are kept.', kind: 'number', default: 128, min: 1, max: 65_536, unit: 'MB' },
    ],
    extra: { label: 'More configuration', hint: 'Lines for postgresql.conf; they win over the settings above. Used from the next start on.', placeholder: "log_statement = 'all'" },
  },
  defaultPort: 5432,
  reserved: ['port', 'data_directory', 'config_file'],
  // The "fast" shutdown: connections are closed. SIGTERM would wait for them.
  stopSignal: 'SIGINT',

  versions: async (read) => newestFirst((await readTags(read)).map(versionOfTag)),

  async artifact(version, read): Promise<ServerArtifact> {
    const target = TARGETS[`${process.platform}-${process.arch}`];
    if (!target) throw new Error(`There is no download of PostgreSQL for this computer (${process.platform} ${process.arch}).`);
    const tag = (await readTags(read)).find((item) => versionOfTag(item) === version);
    if (!tag) throw new Error(`PostgreSQL ${version} is not available for download.`);
    const file = `postgresql-${tag}-${target}.tar.gz`;
    const url = `https://github.com/${PROJECT}/releases/download/${tag}/${file}`;
    const value = /\b[0-9a-f]{64}\b/i.exec(await read(`${url}.sha256`))?.[0];
    if (!value) throw new Error(`The checksum of ${file} could not be read.`);
    return { url, file, checksum: { algorithm: 'sha256', value } };
  },

  async inspect(home) {
    if (!fs.existsSync(tool(home, 'postgres')) || !fs.existsSync(tool(home, 'initdb'))) return null;
    const text = await new Promise<string>((resolve, reject) =>
      execFile(tool(home, 'postgres'), ['--version'], { windowsHide: true, timeout: 60_000 }, (error, stdout) =>
        error ? reject(new Error(`This PostgreSQL does not run on this computer: ${error.message.split('\n').slice(0, 3).join(' ')}`)) : resolve(stdout),
      ),
    );
    const version = /\b(\d+\.\d+)/.exec(text)?.[1] ?? null;
    if (version && compareVersions(version, OLDEST) < 0) throw new Error(`This is PostgreSQL ${version}; the app can run 14 and later.`);
    return version;
  },

  async prepare(context) {
    const { directory, settings, port } = context;
    if (!fs.existsSync(dataFolder(context))) await createCluster(context);
    fs.writeFileSync(
      path.join(dataFolder(context), 'tiger.conf'),
      [
        '# Written by the app at every start. Change the settings of the server there.',
        "listen_addresses = '127.0.0.1'",
        `port = ${port}`,
        // The path of a socket can only be short, and the folder of the data is not.
        "unix_socket_directories = ''",
        `max_connections = ${settings.maxConnections as number}`,
        `shared_buffers = ${settings.sharedBuffers as number}MB`,
        // The app shows what comes on the standard output, and reads its levels.
        'logging_collector = off',
        "log_destination = 'stderr'",
        "log_line_prefix = '%m [%p] '",
        "lc_messages = 'C'",
        '',
        context.extra,
        // Must be the one that was checked and is shown.
        `port = ${port}`,
        '',
      ].join('\n'),
    );
    fs.writeFileSync(path.join(directory, 'README.txt'), 'data/postgresql.conf and data/pg_hba.conf can be edited. data/tiger.conf is written by the app at every start.\n');
  },

  command: (context) => ({ file: tool(context.home, 'postgres'), args: ['-D', dataFolder(context)], cwd: context.directory, env: ENVIRONMENT }),

  async ready(context) {
    const program = tool(context.home, 'pg_isready');
    if (!fs.existsSync(program)) return true;
    return context.run({ file: program, args: ['-h', '127.0.0.1', '-p', String(context.port), '-t', '2', '-U', String(context.settings.user), '-d', 'postgres'], env: ENVIRONMENT }, { quiet: true }).then(
      () => true,
      () => false,
    );
  },

  stop: (context) => ({ file: tool(context.home, 'pg_ctl'), args: ['stop', '-D', dataFolder(context), '-m', 'fast', '-W'], env: ENVIRONMENT }),

  // A wrong line in the configuration is only a LOG message, before a FATAL one that does not name it.
  levelOf: (line) => (/ LOG: .* in file ".*" line \d+/.test(line) ? 'error' : null) ?? LEVELS[/^\d{4}-\d\d-\d\d [\d:.]+ \S+ \[\d+\] ([A-Z]+\d?):/.exec(line)?.[1] ?? ''] ?? null,

  connection: ({ port, settings }) => [
    { label: 'Address', value: `localhost:${port}` },
    { label: 'User', value: String(settings.user) },
    { label: 'Database', value: 'postgres' },
    { label: 'URL', value: `postgresql://${encodeURIComponent(String(settings.user))}@localhost:${port}/postgres` },
  ],
};

// DETAIL, HINT, CONTEXT and STATEMENT belong to the message before them.
const LEVELS: Record<string, ServerLogLevel> = { LOG: 'info', INFO: 'info', NOTICE: 'info', WARNING: 'warning', ERROR: 'error', FATAL: 'error', PANIC: 'error', DEBUG1: 'debug', DEBUG2: 'debug', DEBUG3: 'debug', DEBUG4: 'debug', DEBUG5: 'debug' };

/** Its messages are read by the app. Without a language set, PostgreSQL also refuses to start on macOS. */
const ENVIRONMENT = { LC_ALL: 'C' };

const tool = (home: string, name: string) => path.join(home, 'bin', process.platform === 'win32' ? `${name}.exe` : name);
const dataFolder = ({ directory }: ServerContext) => path.join(directory, 'data');

/** Sets up the data in a folder of another name, so that a half-made one is never used. */
async function createCluster(context: ServerContext): Promise<void> {
  const { home, directory, settings, version } = context;
  const target = path.join(directory, 'data.new');
  const passwordFile = path.join(directory, 'password.tmp');
  const password = settings.password as string;
  // "builtin" and ICU know the letters of all languages, and sort the same on every system.
  const major = Number(version.split('.')[0]);
  const locales = major >= 17 ? [['--locale-provider=builtin', '--builtin-locale=C.UTF-8', '--locale=C']] : major >= 15 ? [['--locale-provider=icu', '--icu-locale=und', '--locale=C'], ['--locale=C']] : [['--locale=C']];
  try {
    if (password) fs.writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
    for (const [index, locale] of locales.entries()) {
      await removeFolder(target);
      try {
        await context.run({
          file: tool(home, 'initdb'),
          args: ['-D', target, '-U', settings.user as string, '--encoding=UTF8', ...locale, ...(password ? ['--auth=scram-sha-256', `--pwfile=${passwordFile}`] : ['--auth=trust'])],
          env: ENVIRONMENT,
        });
        break;
      } catch (error) {
        if (index === locales.length - 1 || context.signal.aborted) throw error;
      }
    }
  } finally {
    fs.rmSync(passwordFile, { force: true });
  }
  fs.appendFileSync(path.join(target, 'postgresql.conf'), "\n# The settings made in the app; what is below this line wins over them.\ninclude = 'tiger.conf'\n");
  fs.renameSync(target, dataFolder(context));
}
