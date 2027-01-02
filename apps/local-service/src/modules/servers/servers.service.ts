import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import type { CreateServerPayload, ManagedServer, ServerLogPage, ServerProduct, ServerProgress, ServerSettings, ServerState, ServerVersions, UpdateServerPayload } from '@tiger-developer-platform/contracts';
import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { CredentialService } from '../../core/credentials/credential.service';
import { SecretVault } from '../../core/credentials/secret-vault';
import { StorageService } from '../../core/storage/storage.service';
import { freePort, freePortFrom, isFree, isOpen } from './ports';
import { memoryOf, runTool, spawnGuarded } from './process';
import { ServerLog } from './server-log';
import { SERVER_RECIPES, type ServerCommand, type ServerContext, type ServerRecipe } from './server-recipe';
import { checkExtra, parseSettings } from './settings';
import { removeFolder, ServerSoftwareService } from './software.service';
import { newestFirst } from './versions';

const VAULT_KEY_ACCOUNT = 'servers-vault-key';
/** A server that has not stopped by then is ended. */
const STOP_TIMEOUT_MS = 30_000;
/** The same when the app closes; the service itself has 5 seconds. */
const QUIT_TIMEOUT_MS = 3_500;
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
}

/** What is known of a server only while the app runs. */
interface Runtime {
  recipe: ServerRecipe;
  state: ServerState;
  problem: string | null;
  progress: ServerProgress | null;
  child: ChildProcess | null;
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
  create(payload: CreateServerPayload): ManagedServer {
    const recipe = this.recipe(payload.product);
    if (!payload.version === !payload.archive) throw new BadRequestException('Choose a version or an archive.');
    if (payload.archive) this.checkArchive(payload.archive);
    const id = randomUUID();
    this.write(id, recipe, payload, null, payload.version ?? '', payload.archive ?? null);
    this.start(id);
    return this.get(id);
  }

  update(id: string, payload: UpdateServerPayload): ManagedServer {
    const row = this.row(id);
    this.write(id, this.recipe(row.product), payload, row, row.version, row.archive);
    return this.get(id);
  }

  /** Deletes the server with its data, and the program files when no other server needs them. */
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
    if (row.version && !this.rows().some((other) => other.product === row.product && other.version === row.version)) {
      await this.software.remove(this.recipe(row.product), row.version).catch((error: unknown) => this.logger.warn(`The files of ${row.product} ${row.version} could not be deleted: ${String(error)}`));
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
      .catch((error: unknown) => {
        // A server that is running by now was stopped by what ended the job.
        if (abort.signal.aborted) return;
        this.fail(runtime, messageOf(error));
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
    if (row.archive !== null || !this.software.isInstalled(recipe, row.version)) {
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
    const startedWith = fingerprint(row);
    runtime.log.app(`Starting ${recipe.product.name} ${row.version} on port ${row.port}`);
    await recipe.prepare(context);
    signal.throwIfAborted();
    await this.runServer(recipe, context, runtime, startedWith);
  }

  private async runServer(recipe: ServerRecipe, context: ServerContext, runtime: Runtime, startedWith: string): Promise<void> {
    const { signal, port } = context;
    const child = spawnGuarded(recipe.command(context), recipe.stopSignal);
    runtime.child = child;
    runtime.context = context;
    runtime.startedWith = startedWith;
    const streams = [child.stdout!, child.stderr!].map((stream) => {
      const sink = runtime.log.stream();
      stream.on('data', (chunk: Buffer) => sink.push(chunk));
      stream.on('end', () => sink.end());
      return stream;
    });
    let ended = false;
    const exited = new Promise<string>((resolve) => {
      child.once('error', (error) => resolve(`The program could not be started: ${error.message}`));
      child.once('exit', (code, killedBy) => {
        // What it wrote last can still be on its way.
        const wait = Promise.race([Promise.all(streams.map((stream) => new Promise<void>((end) => (stream.readableEnded ? end() : void stream.once('close', end))))), delay(1000)]);
        void wait.then(() => resolve(killedBy ? `It was ended from outside (${killedBy}).` : `It stopped with code ${code}.`));
      });
    });
    void exited.then((how) => {
      ended = true;
      if (runtime.child !== child) return;
      runtime.child = null;
      runtime.startedAt = null;
      runtime.memory = null;
      runtime.startedWith = null;
      // Stopping it was asked for: `halt` goes on from here.
      if (runtime.stopping || signal.aborted) return;
      this.fail(runtime, [how, runtime.log.lastError()].filter(Boolean).join('\n'), how);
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

  /** `logged`: less than the problem when the log has the rest already. */
  private fail(runtime: Runtime, problem: string, logged = problem): void {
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
    if (child && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      runtime.log.app('Stopping');
      const gone = new Promise<true>((resolve) => child.once('exit', () => resolve(true)));
      await this.askToStop(runtime.recipe, runtime, child);
      if (!(await Promise.race([gone, delay(timeout, false, { ref: false })]))) {
        runtime.log.app('It did not stop in time and was ended');
        child.kill('SIGKILL');
        await Promise.race([gone, delay(2000, false, { ref: false })]);
      }
    }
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
      home: this.software.home(recipe, row.version),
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
    void memoryOf(running.map((runtime) => runtime.child!.pid!)).then((found) => {
      for (const runtime of running) if (runtime.child?.pid) runtime.memory = found.get(runtime.child.pid) ?? null;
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
      runtime = { recipe, state: 'stopped', problem: null, progress: null, child: null, context: null, startedAt: null, startedWith: null, memory: null, job: null, stopping: null, log: new ServerLog(this.directory(row.id), recipe.levelOf) };
      this.runtimes.set(row.id, runtime);
    }
    return runtime;
  }

  private checkArchive(archive: string): void {
    if (!path.isAbsolute(archive) || !fs.statSync(archive, { throwIfNoEntry: false })?.isFile()) throw new BadRequestException(`There is no file ${archive}.`);
    if (!/\.(tgz|tar\.gz|zip)$/i.test(archive)) throw new BadRequestException('Choose a .tgz, .tar.gz or .zip file.');
  }

  private write(id: string, recipe: ServerRecipe, payload: UpdateServerPayload, before: ServerRow | null, version: string, archive: string | null): void {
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
        `INSERT INTO managed_servers (id, name, product, version, port, settings_json, secrets_encrypted, extra, archive) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, port = excluded.port, settings_json = excluded.settings_json, secrets_encrypted = excluded.secrets_encrypted, extra = excluded.extra`,
      )
      .run(id, payload.name.trim(), recipe.product.id, version, payload.port, JSON.stringify(part(false)), Object.keys(secrets).length ? this.vault.encrypt(JSON.stringify(secrets)) : '', payload.extra, archive);
  }

  private settingsOf(row: ServerRow): ServerSettings {
    const { fields } = this.recipe(row.product).product;
    return parseSettings(fields, { ...(JSON.parse(row.settings_json) as ServerSettings), ...this.secretsOf(row) }, null);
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
    const settings = JSON.parse(row.settings_json) as ServerSettings;
    return {
      id: row.id,
      name: row.name,
      product: row.product,
      version: row.version,
      port: row.port,
      settings,
      savedSecrets: this.savedSecrets(row),
      extra: row.extra,
      state: runtime.state,
      problem: runtime.problem,
      progress: runtime.progress,
      restartNeeded: runtime.startedWith !== null && runtime.startedWith !== fingerprint(row),
      startedAt: runtime.startedAt,
      pid: runtime.child?.pid ?? null,
      memory: runtime.memory,
      connection: recipe.connection({ port: row.port, settings }),
      directory: this.directory(row.id),
    };
  }
}

/** What a running server was started with; the name does not matter to it. */
const fingerprint = (row: ServerRow) => JSON.stringify([row.port, row.settings_json, row.extra]);

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
