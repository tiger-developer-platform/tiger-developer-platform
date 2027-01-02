import type { Toolchain, ToolchainDownload, ToolchainReleases, Toolchains } from '@tiger-developer-platform/contracts';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';

import { removeFolder, type Software, type SoftwareArtifact, type SoftwareStore } from '../../../core/software/software-store';
import { compareVersions } from '../../../core/software/versions';
import type { ToolchainProvider } from '../run-recipe';

const windows = process.platform === 'win32';
const exe = (name: string) => (windows ? `${name}.exe` : name);
const ADOPTIUM = 'https://api.adoptium.net/v3';
const OS = { darwin: 'mac', win32: 'windows' }[process.platform as string] ?? 'linux';
const ARCHITECTURE = { arm64: 'aarch64', x64: 'x64' }[process.arch as string] ?? process.arch;

/** "1.8.0_432" → "8.0.432", "25" → "25.0.0". */
export function javaVersion(text: string): string | null {
  const numbers = text.replace(/^1\.(?=\d)/, '').match(/^\d+(?:[._]\d+)*/)?.[0].split(/[._]/);
  if (!numbers) return null;
  while (numbers.length < 3) numbers.push('0');
  return numbers.slice(0, 4).map(Number).join('.');
}

/** What is in a folder; null when it has no Java. */
async function inspect(home: string): Promise<Omit<Toolchain, 'managed'> | null> {
  const java = path.join(home, 'bin', exe('java'));
  if (!fs.existsSync(java)) return null;
  const release = await fs.promises.readFile(path.join(home, 'release'), 'utf8').catch(() => '');
  const value = (name: string) => new RegExp(`^${name}="?([^"\\r\\n]*)`, 'm').exec(release)?.[1];
  // Without this file it may also be something that only calls a Java, such as /usr/bin/java.
  const known = value('JAVA_VERSION') ?? (['lib/jrt-fs.jar', 'lib/rt.jar', 'jre/lib/rt.jar'].some((file) => fs.existsSync(path.join(home, file))) ? await askVersion(java) : null);
  const version = known && javaVersion(known);
  return version ? { home, version, name: value('IMPLEMENTOR') ?? 'Java', complete: fs.existsSync(path.join(home, 'bin', exe('javac'))) } : null;
}

const askVersion = (java: string) => new Promise<string | null>((resolve) => execFile(java, ['-version'], { timeout: 10_000, windowsHide: true }, (_error, out, err) => resolve(/version "([^"]+)"/.exec(out + err)?.[1] ?? null)));

/** A folder, or what is in it on macOS or in a Homebrew package. */
const INSIDE = ['', 'Contents/Home', 'Home', 'libexec/openjdk.jdk/Contents/Home', 'libexec'];

async function inspectAround(folder: string): Promise<Omit<Toolchain, 'managed'> | null> {
  for (const inside of INSIDE) {
    const found = await inspect(path.join(folder, inside));
    if (found) return found;
  }
  return null;
}

/** Where the installers and version managers put them. */
function candidates(env: NodeJS.ProcessEnv): string[] {
  const home = homedir();
  const within = (folder: string, name = /./) => {
    try {
      return fs.readdirSync(folder).filter((entry) => name.test(entry)).map((entry) => path.join(folder, entry));
    } catch {
      return [];
    }
  };
  const list = [env.JAVA_HOME, env.JDK_HOME].filter((folder) => folder !== undefined && path.isAbsolute(folder)) as string[];
  for (const folder of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    const java = path.join(folder, exe('java'));
    if (!path.isAbsolute(folder) || !fs.existsSync(java)) continue;
    try {
      list.push(path.dirname(path.dirname(fs.realpathSync(java))));
    } catch {
      // A broken link.
    }
  }
  for (const folder of ['.jdks', '.sdkman/candidates/java', '.gradle/jdks', '.asdf/installs/java', '.local/share/mise/installs/java', '.jabba/jdk']) list.push(...within(path.join(home, folder)));
  if (process.platform === 'darwin') {
    for (const folder of ['/Library/Java/JavaVirtualMachines', path.join(home, 'Library/Java/JavaVirtualMachines')]) list.push(...within(folder));
    for (const folder of ['/opt/homebrew/opt', '/usr/local/opt']) list.push(...within(folder, /^openjdk/));
  } else if (windows) {
    for (const base of [env.ProgramFiles ?? 'C:\\Program Files', env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs')]) {
      if (base) for (const vendor of ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'AdoptOpenJDK', 'Amazon Corretto', 'Microsoft', 'Zulu', 'BellSoft', 'Semeru', 'RedHat', 'OpenJDK', 'SapMachine']) list.push(...within(path.join(base, vendor)));
    }
    list.push(...within(path.join(home, 'scoop', 'apps'), /jdk|java|temurin|corretto|zulu/i).map((app) => path.join(app, 'current')));
  } else {
    for (const folder of ['/usr/lib/jvm', '/usr/java', '/opt/java']) list.push(...within(folder));
  }
  return list;
}

interface Download extends ToolchainDownload {
  abort: AbortController;
}

interface Asset {
  binary: { package: { link: string; name: string; checksum: string } };
  version: { major: number; minor: number; security: number; patch?: number };
}

/** The JDKs of this computer, and those the app downloads from Eclipse Adoptium. */
export class JavaToolchains implements ToolchainProvider {
  private readonly downloads = new Map<string, Download>();

  constructor(private readonly store: SoftwareStore) {}

  async list(): Promise<Toolchains> {
    const managed = this.store.installed(this.software()).map((version) => this.store.home(this.software(), version));
    const found = new Map<string, Toolchain>();
    for (const [folders, own] of [[managed, true], [candidates(process.env), false]] as const) {
      for (const toolchain of await Promise.all(folders.map(inspectAround))) {
        if (!toolchain) continue;
        const real = await fs.promises.realpath(toolchain.home).catch(() => toolchain.home);
        if (!found.has(real)) found.set(real, { ...toolchain, managed: own });
      }
    }
    const installed = [...found.values()].sort((a, b) => compareVersions(b.version, a.version) || a.home.localeCompare(b.home));
    const complete = installed.filter((toolchain) => toolchain.complete);
    const { JAVA_HOME } = process.env;
    const chosen = (JAVA_HOME && complete.find(({ home }) => path.resolve(home) === path.resolve(JAVA_HOME))) || complete[0];
    return { installed, defaultHome: chosen?.home ?? null, downloads: [...this.downloads.values()].map(({ release, progress, error, home }) => ({ release, progress, error, home })) };
  }

  async releases(): Promise<ToolchainReleases> {
    const { available_releases: all, available_lts_releases: longTerm } = JSON.parse(await this.store.readText(`${ADOPTIUM}/info/available_releases`)) as { available_releases: number[]; available_lts_releases: number[] };
    return { releases: all.sort((a, b) => b - a).map((release) => ({ release: String(release), longTerm: longTerm.includes(release) })), source: 'Eclipse Temurin from adoptium.net and GitHub, checked with its SHA-256 checksum' };
  }

  download(release: string): void {
    if (!/^\d{1,3}$/.test(release)) throw new Error(`"${release}" is not a release of Java.`);
    const running = this.downloads.get(release);
    if (running && !running.error && !running.home) return;
    const download: Download = { release, progress: { step: 'download', done: 0, total: null }, error: null, home: null, abort: new AbortController() };
    this.downloads.set(release, download);
    void this.install(download).then(
      (home) => Object.assign(download, { home, progress: null }),
      (error: unknown) => Object.assign(download, { error: error instanceof Error ? error.message : String(error), progress: null }),
    );
  }

  cancel(release: string): void {
    this.downloads.get(release)?.abort.abort(new Error('Cancelled.'));
    this.downloads.delete(release);
  }

  async check(folder: string): Promise<Toolchain> {
    const start = folder.trim().replace(/^~(?=$|[\\/])/, homedir());
    if (!path.isAbsolute(start)) throw new Error('Enter the full path of the folder.');
    if (!fs.statSync(start, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder ${start}. Choose another Java in the run configuration.`);
    // Also its "bin" folder.
    const found = (await inspectAround(start)) ?? (path.basename(start) === 'bin' ? await inspectAround(path.dirname(start)) : null);
    if (!found) throw new Error(`There is no Java in ${start}. Choose the folder that has "bin" in it.`);
    return { ...found, managed: found.home.startsWith(path.join(this.store.root, path.sep)) };
  }

  async remove(home: string): Promise<void> {
    const software = this.software();
    const version = this.store.installed(software).find((item) => home === this.store.home(software, item) || home.startsWith(path.join(this.store.home(software, item), path.sep)));
    if (!version) throw new Error('Only a Java that the app has downloaded can be deleted here.');
    await removeFolder(this.store.home(software, version));
    for (const [release, download] of this.downloads) if (download.home === home) this.downloads.delete(release);
  }

  stop(): void {
    for (const { abort } of this.downloads.values()) abort.abort(new Error('The app is closing.'));
  }

  /** The one to run with: the folder of the user, or else the one that fits best. */
  async choose(home: string): Promise<Toolchain> {
    if (home) return this.check(home);
    const { installed, defaultHome } = await this.list();
    const toolchain = installed.find((item) => item.home === defaultHome);
    if (!toolchain) throw new Error(installed.length ? 'Only a Java without a compiler (JRE) was found on this computer. Choose or download a JDK in the run configuration.' : 'No Java was found on this computer. Choose or download one in the run configuration.');
    return toolchain;
  }

  private async install(download: Download): Promise<string> {
    const { signal } = download.abort;
    const { version, artifact } = await this.latest(download.release, signal);
    const software = this.software(artifact);
    await this.store.install(software, version, (progress) => void Object.assign(download, { progress }), signal);
    const found = await inspectAround(this.store.home(software, version));
    if (!found) throw new Error('The download has no Java in it.');
    return found.home;
  }

  private async latest(release: string, signal: AbortSignal): Promise<{ version: string; artifact: SoftwareArtifact }> {
    // Old releases are not there for ARM; macOS and Windows also run the others.
    const architectures = ARCHITECTURE === 'aarch64' && OS !== 'linux' ? ['aarch64', 'x64'] : [ARCHITECTURE];
    for (const architecture of architectures) {
      const list = await this.store.readText(`${ADOPTIUM}/assets/latest/${release}/hotspot?os=${OS}&architecture=${architecture}&image_type=jdk&vendor=eclipse`, signal).catch((error: Error & { status?: number }) => {
        if (error.status === 404) return '[]';
        throw error;
      });
      const [asset] = JSON.parse(list) as Asset[];
      if (!asset) continue;
      const { link: url, name: file, checksum } = asset.binary.package;
      const { major, minor, security, patch } = asset.version;
      return { version: [major, minor, security, ...(patch ? [patch] : [])].join('.'), artifact: { url, file, checksum: { algorithm: 'sha256', value: checksum } } };
    }
    throw new Error(`Java ${release} is not published for this computer.`);
  }

  private software(artifact?: SoftwareArtifact): Software {
    return {
      product: { id: 'java', name: 'Java', archives: '', installations: '' },
      artifact: () => (artifact ? Promise.resolve(artifact) : Promise.reject(new Error('Not known.'))),
      inspect: async (home) => (await inspectAround(home))?.version ?? null,
    };
  }
}
