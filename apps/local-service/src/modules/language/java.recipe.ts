import type { Toolchain } from '@tiger-developer-platform/contracts';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

import { locateJava } from '../../core/java-runtime';
import { compareVersions } from '../../core/software/versions';
import { jdtlsHome } from './assets';
import { findSources } from './java-sources';
import type { LanguageRecipe } from './language-recipe';

/** The JDKs of the computer by release, under the names Eclipse has for them. */
export function javaRuntimes(installed: Toolchain[], defaultHome: string | null): Array<{ name: string; path: string; default?: boolean }> {
  const byRelease = new Map<string, Toolchain>();
  for (const toolchain of installed) {
    if (!toolchain.complete) continue;
    const [first, second] = toolchain.version.split(/[._]/);
    const release = first === '1' ? second : first;
    const known = byRelease.get(release);
    if (!known || toolchain.home === defaultHome) byRelease.set(release, toolchain);
  }
  return [...byRelease].map(([release, { home }]) => ({ name: `JavaSE-${Number(release) <= 8 ? `1.${release}` : release}`, path: home, ...(home === defaultHome && { default: true }) }));
}

const list = (folder: string) => readdir(folder).catch(() => [] as string[]);

/** Lombok changes classes while they are compiled, so the server needs it too: the newest one that Maven or Gradle has downloaded. */
async function findLombok(): Promise<string | null> {
  const maven = path.join(homedir(), '.m2/repository/org/projectlombok/lombok');
  const gradle = path.join(homedir(), '.gradle/caches/modules-2/files-2.1/org.projectlombok/lombok');
  const found: Array<{ version: string; file: string }> = [];
  for (const version of await list(maven)) found.push({ version, file: path.join(maven, version, `lombok-${version}.jar`) });
  for (const version of await list(gradle)) for (const hash of await list(path.join(gradle, version))) found.push({ version, file: path.join(gradle, version, hash, `lombok-${version}.jar`) });
  return found.filter(({ file }) => existsSync(file)).sort((a, b) => compareVersions(b.version, a.version))[0]?.file ?? null;
}

const configuration = () => {
  const system = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
  return `config_${system}${process.arch === 'arm64' && system !== 'win' ? '_arm' : ''}`;
};

interface JavaOptions {
  /** Folder of the app for what the server keeps, with a folder for each project. */
  workspaces: () => string;
  toolchains: () => Promise<{ installed: Toolchain[]; defaultHome: string | null }>;
}

/** Java, by Eclipse JDT LS. It runs on the Java that comes with the app, whatever Java the project is for. */
export const javaLanguageRecipe = ({ workspaces, toolchains }: JavaOptions): LanguageRecipe => ({
  type: {
    id: 'java',
    name: 'Java',
    extensions: { '.java': 'java' },
    trust: 'Completion and errors for Java need its Maven or Gradle build, which can run programs and download libraries while it is read.',
  },
  watch: /\.(java|gradle|gradle\.kts|properties)$|(^|[\\/])pom\.xml$/,
  async launch({ id, root }) {
    const home = jdtlsHome();
    const launcher = (await list(path.join(home, 'plugins'))).find((name) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(name));
    if (!launcher) throw new Error(`The Java language server is not in ${home}. In development, "pnpm --filter local-service build:language" puts it there.`);
    const folder = path.join(workspaces(), id);
    await mkdir(folder, { recursive: true });
    const [{ installed, defaultHome }, lombok, sources] = await Promise.all([toolchains(), findLombok(), findSources(root)]);
    const settings = {
      java: {
        configuration: { runtimes: javaRuntimes(installed, defaultHome), updateBuildConfiguration: 'automatic' },
        // Building belongs to the user's own tools: nothing is written to "target" or "build".
        autobuild: { enabled: false },
        signatureHelp: { enabled: true },
        completion: { maxResults: 100, guessMethodArguments: 'off' },
        contentProvider: { preferred: 'fernflower' },
        ...(sources && { project: { sourcePaths: sources.folders, referencedLibraries: ['lib/**/*.jar', 'libs/**/*.jar'] } }),
        import: { gradle: { enabled: true, ...(defaultHome && { java: { home: defaultHome } }) }, maven: { enabled: true } },
      },
    };
    const args = [
      '-Declipse.application=org.eclipse.jdt.ls.core.id1',
      '-Declipse.product=org.eclipse.jdt.ls.core.product',
      '-Dosgi.bundles.defaultStartLevel=4',
      '-Dosgi.checkConfiguration=true',
      `-Dosgi.sharedConfiguration.area=${path.join(home, configuration())}`,
      '-Dosgi.sharedConfiguration.area.readOnly=true',
      '-Dosgi.configuration.cascaded=true',
      '-Djava.import.generatesMetadataFilesAtProjectRoot=false',
      // Some of its code changes the case of names, which goes wrong in Turkish.
      '-Duser.language=en',
      '-Duser.country=US',
      '-Dfile.encoding=UTF-8',
      '-Xms100m',
      '-Xmx2G',
      '-XX:+UseParallelGC',
      '-XX:GCTimeRatio=4',
      '-XX:AdaptiveSizePolicyWeight=90',
      '--add-modules=ALL-SYSTEM',
      '--add-opens',
      'java.base/java.util=ALL-UNNAMED',
      '--add-opens',
      'java.base/java.lang=ALL-UNNAMED',
      ...(lombok ? [`-javaagent:${lombok}`] : []),
      '-jar',
      path.join(home, 'plugins', launcher),
      '-configuration',
      path.join(folder, 'config'),
      '-data',
      path.join(folder, 'data'),
    ];
    return {
      command: { file: locateJava(), args, cwd: root },
      // Without a build, a file it is told of makes the folder a project.
      initializationOptions: { settings, extendedClientCapabilities: { classFileContentsSupport: true }, ...(sources && { triggerFiles: [pathToFileURL(path.join(root, sources.file)).href] }) },
      settings,
    };
  },
  async cleanUp(projectIds) {
    for (const id of await list(workspaces())) if (!projectIds.has(id)) await rm(path.join(workspaces(), id), { recursive: true, force: true });
  },
  activity(method, params) {
    if (method !== 'language/status') return undefined;
    const { type, message = '' } = params as { type: string; message?: string };
    if (type === 'ServiceReady') return null;
    if (type !== 'Starting') return undefined;
    const percentage = /^(\d+)%/.exec(message)?.[1];
    return `Reading the project${percentage ? ` (${percentage}%)` : ''}`;
  },
  async source(uri, request) {
    if (!uri.startsWith('jdt:')) return null;
    const text = await request('java/classFileContents', { uri });
    const name = /\/([^/?]+)\.(?:class|java)\?/.exec(uri)?.[1];
    return typeof text === 'string' && text ? { name: `${name ?? 'Class'}.java`, text } : null;
  },
});
