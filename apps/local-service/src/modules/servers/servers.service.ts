import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import type { CreateServerPayload, ManagedServer, ServerLogPage, ServerProduct, ServerProgramSource, ServerProgress, ServerSettings, ServerState, ServerVersions, UpdateServerPayload } from '@tiger-developer-platform/contracts';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { CredentialService } from '../../core/credentials/credential.service';
import { SecretVault } from '../../core/credentials/secret-vault';
import { ItemCollectionsService } from '../../core/item-collections/item-collections.service';
import { memoryOf, runTool, spawnGuarded } from '../../core/software/process';
import { removeFolder } from '../../core/software/software-store';
import { newestFirst } from '../../core/software/versions';
import { StorageService } from '../../core/storage/storage.service';
import { freePort, freePortFrom, isFree, isOpen } from './ports';
import { ServerLog } from './server-log';
import { SERVER_RECIPES, type ServerCommand, type ServerCompanion, type ServerContext, type ServerRecipe } from './server-recipe';
import { checkExtra, parseSettings } from './settings';
import { ServerSoftwareService } from './software.service';

const VAULT_KEY_ACCOUNT = 'servers-vault-key';
/** A server that has not stopped by then is ended. */
const STOP_TIMEOUT_MS = 30_000;
/** The same when the app closes; the service itself has 5 seconds. */
const QUIT_TIMEOUT_MS = 3_500;
/** For the program next to a server, once the server has stopped. */
const COMPANION_TIMEOUT_MS = 5_000;
/** It goes on this long when the app was killed, so that the server can still stop in order. */
const COMPANION_LINGER_SECONDS = 5;
const READY_INTERVAL_MS = 250;
const MEMORY_INTERVAL_MS = 3_000;
const VERSIONS_CACHE_MS = 30 * 60_000;

interface ServerRow {
  id: string;
  name: string;
  product: string;
  version: string;
  port: number;
  settings_json: string;
  /** Encrypted JSON: the secret settings by name. */
  secrets_encrypted: string;
  extra: string;
  /** File to install from, until that is done. */
  archive: string | null;
  /** Folder of an installation of the user; null: the files are the app's own. */
  home: string | null;
  collection_id: string | null;
}

/** What is known of a server only while the app runs. */
interface Runtime {
  recipe: ServerRecipe;
  state: ServerState;
  problem: string | null;
  progress: ServerProgress | null;
  child: ChildProcess | null;
  /** What runs next to it; `ending` once it is being stopped. */
  companion: { child: ChildProcess; ending: Promise<void> | null } | null;
  /** What the running program was started with. */
  context: ServerContext | null;
  startedAt: string | null;
  /** The settings it was started with. */
  startedWith: string | null;
  memory: number | null;
  log: ServerLog;
  /** Installing and starting; ends when the server runs, failed or was stopped. */
  job: { abort: AbortController; done: Promise<void> } | null;
  stopping: Promise<void> | null;
}

const ACTIVE: ServerState[] = ['installing', 'starting', 'running', 'stopping'];

/** The servers of the user: their settings, and running them. */
@Injectable()
export class ServersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ServersService.name);
  private readonly vault: SecretVault;
  private readonly runtimes = new Map<string, Runtime>();
  private readonly versionLists = new Map<string, { at: number; versions: string[] }>();
  private memoryAt = 0;
  private closing = false;

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
    private readonly backups: BackupRegistry,
    private readonly software: ServerSoftwareService,
    private readonly collections: ItemCollectionsService,
    @Inject(SERVER_RECIPES) private readonly recipes: ServerRecipe[],
  ) {
    this.vault = new SecretVault(credentials, VAULT_KEY_ACCOUNT);
  }

  onModuleInit(): void {
    this.backups.register({ accounts: () => [VAULT_KEY_ACCOUNT] });
  }

  /** Servers stop with the app. */
  async onModuleDestroy(): Promise<void> {
    this.closing = true;
    await Promise.allSettled([...this.runtimes.values()].map((runtime) => this.halt(runtime, QUIT_TIMEOUT_MS)));
    for (const { log } of this.runtimes.values()) log.flush();
  }

  private get db() {
    return this.storage.getDatabase();
  }

  // --- What can be installed ------------------------------------------------

  async products(): Promise<ServerProduct[]> {
    const taken = new Set(this.rows().map((row) => row.port));
    return Promise.all(this.recipes.map(async ({ product, defaultPort }) => ({ ...product, suggestedPort: await freePortFrom(defaultPort, taken) })));
  }

  async versions(product: string): Promise<ServerVersions> {
    const recipe = this.recipe(product);
    const installed = this.software.installed(recipe);
    let known = this.versionLists.get(product);
    let error: string | null = null;
    if (!known || Date.now() - known.at > VERSIONS_CACHE_MS) {
      try {
        known = { at: Date.now(), versions: await recipe.versions(this.software.readText) };
        this.versionLists.set(product, known);
      } catch (failure) {
        error = messageOf(failure);
      }
    }
    return { versions: newestFirst([...(known?.versions ?? []), ...installed]).map((version) => ({ version, installed: installed.includes(version) })), error };
  }

  // --- Servers ----------------------------------------------------------------

  list(): ManagedServer[] {
    this.measure();
    return this.rows().map((row) => this.toServer(row));
  }

  get(id: string): ManagedServer {
    return this.toServer(this.row(id));
  }

  /** Saves a new server, and installs and starts it. */
  async create(payload: CreateServerPayload): Promise<ManagedServer> {
    const recipe = this.recipe(payload.product);
    const program = await this.programOf(recipe, payload);
    const collectionId = this.collections.check('servers', payload.collectionId);
    const id = randomUUID();
    this.write(id, recipe, payload, null, { ...program, collection_id: collectionId });
    this.start(id);
    return this.get(id);
  }

  update(id: string, payload: UpdateServerPayload): ManagedServer {
    const row = this.row(id);
    this.write(id, this.recipe(row.product), payload, row, row);
    return this.get(id);
  }

  /** Stops the server, and starts it with another program. Its settings and data stay. */
  async changeProgram(id: string, source: ServerProgramSource): Promise<ManagedServer> {
    const row = this.row(id);
    const { version, archive, home } = await this.programOf(this.recipe(row.product), source);
    const runtime = this.runtime(row);
    while (ACTIVE.includes(runtime.state)) await this.halt(runtime, STOP_TIMEOUT_MS);
    // Files of the app that are not needed now stay, as they may be hard to get again; `remove` deletes them.
    this.db.prepare('UPDATE managed_servers SET version = ?, archive = ?, home = ? WHERE id = ?').run(version, archive, home, id);
    this.start(id);
    return this.get(id);
  }

  private async programOf(recipe: ServerRecipe, { version, archive, home }: ServerProgramSource): Promise<Pick<ServerRow, 'version' | 'archive' | 'home'>> {
    if ([version, archive, home].filter(Boolean).length !== 1) throw new BadRequestException('Choose a version, an archive or an installation.');
    if (archive) this.checkArchive(archive);
    const installation = home ? await this.software.findInstallation(recipe, home.trim()).catch((error: unknown) => Promise.reject(new BadRequestException(messageOf(error)))) : null;
    return { version: installation?.version ?? version ?? '', archive: archive ?? null, home: installation?.home ?? null };
  }

  move(id: string, collectionId: string | null): ManagedServer {
    this.row(id);
    this.db.prepare('UPDATE managed_servers SET collection_id = ? WHERE id = ?').run(this.collections.check('servers', collectionId), id);
    return this.get(id);
  }

  /** Deletes the server with its data, and the app's own files of this product that no server needs any more. */
  async remove(id: string): Promise<void> {
    const row = this.row(id);
    const runtime = this.runtime(row);
    await this.halt(runtime, STOP_TIMEOUT_MS);
    runtime.log.close();
    await removeFolder(this.directory(id)).catch((error: unknown) => {
      throw new ConflictException(`The files of "${row.name}" could not be deleted; another program may be using them. ${messageOf(error)}`);
    });
    this.db.prepare('DELETE FROM managed_servers WHERE id = ?').run(id);
    this.runtimes.delete(id);
    const recipe = this.recipe(row.product);
    const others = this.rows().filter((other) => !other.home && other.product === row.product);
    // Which version is in an archive is not known before it is unpacked.
    if (others.some((other) => other.archive !== null)) return;
    for (const version of this.software.installed(recipe).filter((installed) => !others.some((other) => other.version === installed))) {
      await this.software.remove(recipe, version).catch((error: unknown) => this.logger.warn(`The files of ${row.product} ${version} could not be deleted: ${String(error)}`));
    }
  }

  log(id: string, after: number): ServerLogPage {
    return this.runtime(this.row(id)).log.after(after);
  }

  /** The value of a secret setting, for the user to sign in with. */
  secret(id: string, name: string): string {
    const value = this.settingsOf(this.row(id))[name];
    if (typeof value !== 'string' || !this.recipe(this.row(id).product).product.fields.some((field) => field.name === name && field.kind === 'secret')) throw new NotFoundException('There is no such value.');
    return value;
  }

  // --- Running ----------------------------------------------------------------

  /** Returns at once; the state tells how it goes. */
  start(id: string): void {
    const row = this.row(id);
    const runtime = this.runtime(row);
    if (this.closing) throw new ConflictException('The app is closing.');
    if (ACTIVE.includes(runtime.state)) throw new ConflictException(`"${row.name}" is ${runtime.state}.`);
    const abort = new AbortController();
    runtime.state = 'starting';
    runtime.problem = null;
    const done = this.launch(id, runtime, abort.signal)
      .catch(async (error: unknown) => {
        // A server that is running by now was stopped by what ended the job.
        if (!abort.signal.aborted) await this.fail(runtime, messageOf(error));
      })
      .finally(() => {
        runtime.progress = null;
        if (runtime.job?.abort === abort) runtime.job = null;
      });
    runtime.job = { abort, done };
  }

  async stop(id: string): Promise<void> {
    await this.halt(this.runtime(this.row(id)), STOP_TIMEOUT_MS);
  }

  async restart(id: string): Promise<void> {
    await this.stop(id);
    this.start(id);
  }

  private async launch(id: string, runtime: Runtime, signal: AbortSignal): Promise<void> {
    let row = this.row(id);
    const recipe = this.recipe(row.product);
    const onProgress = (progress: ServerProgress) => {
      if (!signal.aborted) runtime.progress = progress;
    };
    if (row.home !== null) {
      // It belongs to the user, who may have updated or removed it.
      const { home, version } = await this.software.findInstallation(recipe, row.home);
      signal.throwIfAborted();
      if (version !== row.version) runtime.log.app(`${home} now has version ${version}, before it was ${row.version}`);
      this.db.prepare('UPDATE managed_servers SET version = ?, home = ? WHERE id = ?').run(version, home, id);
      row = this.row(id);
    } else if (row.archive !== null || !this.software.isInstalled(recipe, row.version)) {
      runtime.state = 'installing';
      if (row.archive !== null) {
        runtime.log.app(`Installing ${recipe.product.name} from ${row.archive}`);
        this.checkArchive(row.archive);
        const version = await this.software.installArchive(recipe, row.archive, onProgress, signal);
        this.db.prepare('UPDATE managed_servers SET version = ?, archive = NULL WHERE id = ?').run(version, id);
      } else {
        runtime.log.app(`Downloading ${recipe.product.name} ${row.version}`);
        await this.software.install(recipe, row.version, onProgress, signal);
      }
      signal.throwIfAborted();
      row = this.row(id);
      runtime.log.app(`${recipe.product.name} ${row.version} is installed`);
      runtime.state = 'starting';
    }
    onProgress({ step: 'prepare', done: 0, total: null });
    const free = await isFree(row.port);
    signal.throwIfAborted();
    if (!free) throw new Error(`Port ${row.port} is used by another program. Stop that one, or give this server another port.`);

    const context = this.contextOf(row, runtime, signal);
    fs.mkdirSync(context.directory, { recursive: true });
    // Without this, it would be set up without a password, and nobody would notice.
    if (row.secrets_encrypted && !this.savedSecrets(row).length && !fs.existsSync(path.join(context.directory, 'data'))) throw new Error('Its password was not in the backup it comes from. Delete this server and create it again with a password.');
    const startedWith = this.fingerprint(row);
    runtime.log.app(`Starting ${recipe.product.name} ${row.version} on port ${row.port}`);
    const companion = await recipe.prepare(context);
    signal.throwIfAborted();
    if (companion) await this.runCompanion(companion, runtime, signal);
    await this.runServer(recipe, context, runtime, startedWith);
  }

  private async runServer(recipe: ServerRecipe, context: ServerContext, runtime: Runtime, startedWith: string): Promise<void> {
    const { signal, port } = context;
    const child = spawnGuarded(recipe.command(context), recipe.stopSignal);
    runtime.child = child;
    runtime.context = context;
    runtime.startedWith = startedWith;
    let ended = false;
    void this.follow(child, runtime).then((how) => {
      ended = true;
      if (runtime.child !== child) return;
      runtime.child = null;
      runtime.startedAt = null;
      runtime.memory = null;
      runtime.startedWith = null;
      // Stopping it was asked for: `halt` goes on from here.
      if (runtime.stopping || signal.aborted) return;
      void this.fail(runtime, [how, runtime.log.lastError()].filter(Boolean).join('\n'), how);
    });

    while (!ended && !signal.aborted) {
      if ((await isOpen(port)) && ((await recipe.ready?.(context)) ?? true) && !ended && !signal.aborted) {
        runtime.state = 'running';
        runtime.startedAt = new Date().toISOString();
        runtime.log.app(`${recipe.product.name} is ready`);
        return;
      }
      await delay(READY_INTERVAL_MS);
    }
  }

  /** Starts what the server needs next to it, and waits until it can be used. The server cannot go on without it. */
  private async runCompanion({ name, command, port, settled }: ServerCompanion, runtime: Runtime, signal: AbortSignal): Promise<void> {
    runtime.log.app(`Starting ${name}`);
    const child = spawnGuarded(command, 'SIGTERM', COMPANION_LINGER_SECONDS);
    const companion: NonNullable<Runtime['companion']> = { child, ending: null };
    runtime.companion = companion;
    let problem: string | null = null;
    void this.follow(child, runtime).then((how) => {
      problem = [`${name}: ${how}`, runtime.log.lastError()].filter(Boolean).join('\n');
      if (runtime.companion !== companion || companion.ending) return;
      runtime.companion = null;
      const server = runtime.child;
      // Before the server is started, the loop below tells it.
      if (!server || runtime.stopping || signal.aborted) return;
      runtime.child = null;
      runtime.startedAt = null;
      runtime.memory = null;
      runtime.startedWith = null;
      server.kill('SIGKILL');
      void this.fail(runtime, problem, `${name}: ${how}`);
    });
    const check = () => {
      signal.throwIfAborted();
      if (problem !== null) throw new Error(problem);
    };
    while (!(await isOpen(port))) {
      check();
      await delay(READY_INTERVAL_MS);
    }
    await settled?.();
    check();
  }

  /** Writes what a program says to the log, and tells how it ended. */
  private follow(child: ChildProcess, runtime: Runtime): Promise<string> {
    const streams = [child.stdout!, child.stderr!].map((stream) => {
      const sink = runtime.log.stream();
      stream.on('data', (chunk: Buffer) => sink.push(chunk));
      stream.on('end', () => sink.end());
      return stream;
    });
    return new Promise<string>((resolve) => {
      child.once('error', (error) => resolve(`The program could not be started: ${error.message}`));
      child.once('exit', (code, killedBy) => {
        // What it wrote last can still be on its way.
        const wait = Promise.race([Promise.all(streams.map((stream) => new Promise<void>((end) => (stream.readableEnded ? end() : void stream.once('close', end))))), delay(1000)]);
        void wait.then(() => resolve(killedBy ? `It was ended from outside (${killedBy}).` : `It stopped with code ${code}.`));
      });
    });
  }

  private endCompanion(runtime: Runtime, timeout: number): Promise<void> {
    const { companion } = runtime;
    if (!companion) return Promise.resolve();
    return (companion.ending ??= endProcess(companion.child, timeout, () => companion.child.kill('SIGTERM')).then(() => {
      if (runtime.companion === companion) runtime.companion = null;
    }));
  }

  /** `logged`: less than the problem when the log has the rest already. */
  private async fail(runtime: Runtime, problem: string, logged = problem): Promise<void> {
    await this.endCompanion(runtime, COMPANION_TIMEOUT_MS);
    // It was stopped meanwhile.
    if (runtime.stopping || !ACTIVE.includes(runtime.state)) return;
    runtime.state = 'failed';
    runtime.problem = problem;
    runtime.log.app(logged);
    runtime.log.flush();
  }

  /** Stops what the server is doing, whatever that is. */
  private halt(runtime: Runtime, timeout: number): Promise<void> {
    runtime.stopping ??= this.stopNow(runtime, timeout).finally(() => (runtime.stopping = null));
    return runtime.stopping;
  }

  private async stopNow(runtime: Runtime, timeout: number): Promise<void> {
    if (!ACTIVE.includes(runtime.state)) return;
    runtime.state = 'stopping';
    runtime.progress = null;
    const { child, job } = runtime;
    job?.abort.abort(new Error('Stopped.'));
    if (child && isAlive(child)) {
      runtime.log.app('Stopping');
      if (!(await endProcess(child, timeout, () => this.askToStop(runtime.recipe, runtime, child)))) runtime.log.app('It did not stop in time and was ended');
    }
    await this.endCompanion(runtime, Math.min(timeout / 3, COMPANION_TIMEOUT_MS));
    await Promise.race([job?.done, delay(Math.min(timeout, 5000), undefined, { ref: false })]);
    runtime.child = null;
    runtime.startedAt = null;
    runtime.startedWith = null;
    runtime.memory = null;
    runtime.state = 'stopped';
    runtime.problem = null;
    runtime.log.app('Stopped');
    runtime.log.flush();
  }

  private async askToStop(recipe: ServerRecipe, runtime: Runtime, child: ChildProcess): Promise<void> {
    if (process.platform === 'win32' && recipe.stop && runtime.context) {
      const result = await runTool(recipe.stop(runtime.context), AbortSignal.timeout(10_000)).catch(() => null);
      if (result?.code === 0) return;
    }
    // On Windows this ends the program at once.
    child.kill(recipe.stopSignal);
  }

  private contextOf(row: ServerRow, runtime: Runtime, signal: AbortSignal): ServerContext {
    const recipe = this.recipe(row.product);
    return {
      version: row.version,
      home: row.home ?? this.software.home(recipe, row.version),
      directory: this.directory(row.id),
      port: row.port,
      settings: this.settingsOf(row),
      extra: row.extra,
      signal,
      freePort,
      run: async (command: ServerCommand, { quiet = false } = {}) => {
        const sink = quiet ? null : runtime.log.stream();
        const { code, output } = await runTool(command, signal, (chunk) => sink?.push(chunk));
        sink?.end();
        if (code !== 0) throw new Error(`${path.basename(command.file)} failed: ${output.trim().split('\n').slice(-4).join('\n').slice(0, 800) || `code ${code}`}`);
        return output;
      },
    };
  }

  /** Asks for the memory now and then, as the list is read often. */
  private measure(): void {
    const running = [...this.runtimes.values()].filter((runtime) => runtime.child?.pid);
    if (!running.length || Date.now() - this.memoryAt < MEMORY_INTERVAL_MS) return;
    this.memoryAt = Date.now();
    const pidsOf = ({ child, companion }: Runtime) => [child?.pid, companion?.child.pid].filter((pid) => pid !== undefined);
    void memoryOf(running.flatMap(pidsOf)).then((found) => {
      for (const runtime of running) if (runtime.child?.pid) runtime.memory = pidsOf(runtime).reduce((sum, pid) => sum + (found.get(pid) ?? 0), 0) || null;
    });
  }

  // --- Storage ----------------------------------------------------------------

  private recipe(product: string): ServerRecipe {
    const recipe = this.recipes.find((item) => item.product.id === product);
    if (!recipe) throw new BadRequestException(`This version of the app cannot run "${product}".`);
    return recipe;
  }

  private directory(id: string): string {
    return path.join(this.software.root, 'data', id);
  }

  private rows(): ServerRow[] {
    const rows = this.db.prepare('SELECT * FROM managed_servers ORDER BY name COLLATE NOCASE, id').all() as ServerRow[];
    // A newer version of the app may have saved others.
    return rows.filter((row) => this.recipes.some((recipe) => recipe.product.id === row.product));
  }

  private row(id: string): ServerRow {
    const row = this.db.prepare('SELECT * FROM managed_servers WHERE id = ?').get(id) as ServerRow | undefined;
    if (!row) throw new NotFoundException('The server was deleted.');
    return row;
  }

  private runtime(row: ServerRow): Runtime {
    let runtime = this.runtimes.get(row.id);
    if (!runtime) {
      const recipe = this.recipe(row.product);
      runtime = { recipe, state: 'stopped', problem: null, progress: null, child: null, companion: null, context: null, startedAt: null, startedWith: null, memory: null, job: null, stopping: null, log: new ServerLog(this.directory(row.id), recipe.levelOf) };
      this.runtimes.set(row.id, runtime);
    }
    return runtime;
  }

  private checkArchive(archive: string): void {
    if (!path.isAbsolute(archive) || !fs.statSync(archive, { throwIfNoEntry: false })?.isFile()) throw new BadRequestException(`There is no file ${archive}.`);
    if (!/\.(tgz|tar\.gz|zip)$/i.test(archive)) throw new BadRequestException('Choose a .tgz, .tar.gz or .zip file.');
  }

  private write(id: string, recipe: ServerRecipe, payload: UpdateServerPayload, before: ServerRow | null, source: Pick<ServerRow, 'version' | 'archive' | 'home' | 'collection_id'>): void {
    const { fields } = recipe.product;
    const other = this.rows().find((row) => row.id !== id && row.port === payload.port);
    if (other) throw new BadRequestException(`Port ${payload.port} is the one of "${other.name}". Choose another one.`);
    checkExtra(payload.extra, recipe.reserved);
    const settings = parseSettings(fields, payload.settings, before && this.settingsOf(before));
    const isSecret = (name: string) => fields.some((field) => field.name === name && field.kind === 'secret');
    const part = (secret: boolean) => Object.fromEntries(Object.entries(settings).filter(([name, value]) => isSecret(name) === secret && (!secret || value !== '')));
    const secrets = part(true);
    this.db
      .prepare(
        `INSERT INTO managed_servers (id, name, product, port, settings_json, secrets_encrypted, extra, version, archive, home, collection_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, port = excluded.port, settings_json = excluded.settings_json, secrets_encrypted = excluded.secrets_encrypted, extra = excluded.extra`,
      )
      .run(id, payload.name.trim(), recipe.product.id, payload.port, JSON.stringify(part(false)), Object.keys(secrets).length ? this.vault.encrypt(JSON.stringify(secrets)) : '', payload.extra, source.version, source.archive, source.home, source.collection_id);
  }

  private settingsOf(row: ServerRow): ServerSettings {
    const { fields } = this.recipe(row.product).product;
    return parseSettings(fields, { ...(JSON.parse(row.settings_json) as ServerSettings), ...this.secretsOf(row) }, null);
  }

  /** Without the secrets. Settings that came with a later version of the app have their defaults. */
  private openSettingsOf(row: ServerRow): ServerSettings {
    const fields = this.recipe(row.product).product.fields.filter((field) => field.kind !== 'secret');
    return parseSettings(fields, JSON.parse(row.settings_json) as ServerSettings, null);
  }

  /** What a running server was started with; the name does not matter to it. */
  private fingerprint(row: ServerRow): string {
    return JSON.stringify([row.port, this.openSettingsOf(row), row.extra]);
  }

  private secretsOf(row: ServerRow): ServerSettings {
    if (!row.secrets_encrypted) return {};
    try {
      return JSON.parse(this.vault.decrypt(row.secrets_encrypted)) as ServerSettings;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      // From a backup without secrets, or another computer.
      return {};
    }
  }

  private savedSecrets(row: ServerRow): string[] {
    try {
      return Object.keys(this.secretsOf(row));
    } catch {
      // The credential store cannot be used now; starting says so.
      return [];
    }
  }

  private toServer(row: ServerRow): ManagedServer {
    const recipe = this.recipe(row.product);
    const runtime = this.runtime(row);
    const settings = this.openSettingsOf(row);
    return {
      id: row.id,
      name: row.name,
      product: row.product,
      version: row.version,
      home: row.home,
      collectionId: row.collection_id,
      port: row.port,
      settings,
      savedSecrets: this.savedSecrets(row),
      extra: row.extra,
      state: runtime.state,
      problem: runtime.problem,
      progress: runtime.progress,
      restartNeeded: runtime.startedWith !== null && runtime.startedWith !== this.fingerprint(row),
      startedAt: runtime.startedAt,
      pid: runtime.child?.pid ?? null,
      memory: runtime.memory,
      connection: recipe.connection({ port: row.port, settings }),
      directory: this.directory(row.id),
    };
  }
}

const isAlive = (child: ChildProcess) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

/** Asks a program to stop, and ends it when it does not in time; then gives false. */
async function endProcess(child: ChildProcess, timeout: number, ask: () => unknown): Promise<boolean> {
  if (!isAlive(child)) return true;
  const gone = new Promise<true>((resolve) => child.once('exit', () => resolve(true)));
  await ask();
  if (await Promise.race([gone, delay(timeout, false, { ref: false })])) return true;
  child.kill('SIGKILL');
  await Promise.race([gone, delay(2000, false, { ref: false })]);
  return false;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
