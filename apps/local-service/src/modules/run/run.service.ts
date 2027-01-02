import { BadRequestException, ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ActiveRun, RunConfiguration, RunConfigurationPayload, RunSettings, RunTarget, RunType, RunVariable } from '@tiger-developer-platform/contracts';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { BackupRegistry } from '../../core/backup/backup.registry';
import { CredentialService } from '../../core/credentials/credential.service';
import { SecretVault } from '../../core/credentials/secret-vault';
import { StorageService } from '../../core/storage/storage.service';
import { ProjectFiles } from '../projects/project-files';
import { ProjectsService } from '../projects/projects.service';
import { TerminalsService } from '../terminal/terminals.service';
import { parseEnvFile, splitArguments } from './arguments';
import { RUN_RECIPES, type RunRecipe, type ToolchainProvider } from './run-recipe';

const VAULT_KEY_ACCOUNT = 'run-vault-key';
/** Longer than a program gets to end. */
const STOP_TIMEOUT_MS = 15_000;

interface RunRow {
  id: string;
  project_id: string;
  type: string;
  name: string;
  /** What cannot be a secret: `Plain`. */
  settings_json: string;
  /** Encrypted JSON of `Hidden`; '' when all of it is empty. */
  secrets_encrypted: string;
}

interface Plain {
  settings: RunSettings;
  workingDirectory: string;
  envFile: string;
}

/** Passwords are given in all of these. */
interface Hidden {
  args: string;
  env: RunVariable[];
  settings: RunSettings;
}

interface Running extends ActiveRun {
  ended: Promise<void>;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Run configurations of the projects, and the programs they have started. */
@Injectable()
export class RunService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RunService.name);
  private readonly vault: SecretVault;
  private readonly runs = new Map<string, Running>();
  /** Starts of the same configuration come one after the other. */
  private readonly starting = new Set<string>();

  constructor(
    private readonly storage: StorageService,
    credentials: CredentialService,
    private readonly backups: BackupRegistry,
    private readonly projects: ProjectsService,
    private readonly terminals: TerminalsService,
    @Inject(RUN_RECIPES) private readonly recipes: RunRecipe[],
  ) {
    this.vault = new SecretVault(credentials, VAULT_KEY_ACCOUNT);
  }

  onModuleInit(): void {
    this.backups.register({ accounts: () => [VAULT_KEY_ACCOUNT] });
  }

  onModuleDestroy(): void {
    this.runs.clear();
  }

  private get db() {
    return this.storage.getDatabase();
  }

  types(): RunType[] {
    return this.recipes.map(({ type }) => type);
  }

  async targets(projectId: string, type: string, file?: string): Promise<RunTarget[]> {
    const root = await this.projects.folderOf(projectId);
    if (file !== undefined) new ProjectFiles(root).resolve(file);
    return this.recipe(type).targets(root, file);
  }

  toolchains(type: string): ToolchainProvider {
    const { toolchains } = this.recipe(type);
    if (!toolchains) throw new NotFoundException('Nothing has to be chosen for programs of this type.');
    return toolchains;
  }

  // --- Configurations ---------------------------------------------------------

  list(): RunConfiguration[] {
    return (this.db.prepare('SELECT * FROM run_configurations ORDER BY name COLLATE NOCASE, id').all() as RunRow[]).map((row) => {
      try {
        return this.toConfiguration(row);
      } catch (error) {
        // The others can still be used.
        this.logger.warn(`The secrets of the run configuration "${row.name}" cannot be read: ${messageOf(error)}`);
        return this.toConfiguration({ ...row, secrets_encrypted: '' });
      }
    });
  }

  create(payload: RunConfigurationPayload): RunConfiguration {
    const id = randomUUID();
    this.write(id, payload);
    return this.toConfiguration(this.row(id));
  }

  update(id: string, payload: RunConfigurationPayload): RunConfiguration {
    this.row(id);
    this.write(id, payload);
    return this.toConfiguration(this.row(id));
  }

  async remove(id: string): Promise<void> {
    this.row(id);
    const run = this.active(id);
    if (run) {
      await this.end(run);
      this.closeTerminal(run);
      this.runs.delete(id);
    }
    this.db.prepare('DELETE FROM run_configurations WHERE id = ?').run(id);
    fs.rmSync(this.workFolder(id), { recursive: true, force: true });
  }

  // --- Running ----------------------------------------------------------------

  activeRuns(): ActiveRun[] {
    return [...this.runs.keys()].flatMap((id) => {
      const run = this.active(id);
      return run ? [{ configurationId: run.configurationId, terminalId: run.terminalId, state: run.state, exitCode: run.exitCode }] : [];
    });
  }

  /** Runs it in a new terminal; what still runs of it is stopped first. */
  async start(id: string): Promise<ActiveRun> {
    if (this.starting.has(id)) throw new ConflictException('It is being started already.');
    this.starting.add(id);
    try {
      const before = this.active(id);
      if (before) await this.end(before);
      return await this.launch(this.toConfiguration(this.row(id)), before?.terminalId);
    } finally {
      this.starting.delete(id);
    }
  }

  stop(id: string): void {
    const run = this.active(id);
    if (!run || run.state === 'ended') return;
    run.state = 'stopping';
    this.terminals.stopTask(run.terminalId);
  }

  private async launch(configuration: RunConfiguration, replaces?: string): Promise<ActiveRun> {
    const { id, name, projectId, type } = configuration;
    const recipe = this.recipe(type);
    const root = await this.projects.folderOf(projectId);
    const cwd = path.resolve(root, configuration.workingDirectory.trim());
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new BadRequestException(`The working directory ${cwd} was not found.`);
    const args = this.readable(() => splitArguments(configuration.args));
    const env = { ...this.readEnvFile(root, configuration.envFile.trim()), ...Object.fromEntries(configuration.env.map(({ name: key, value }) => [key, value])) };
    const work = this.workFolder(id);
    fs.mkdirSync(work, { recursive: true });

    /** The program itself runs, and its exit code is the answer also when it is stopped. */
    let program = false;
    let onEnded: () => void = () => undefined;
    const run: Running = { configurationId: id, terminalId: '', state: 'building', exitCode: null, ended: new Promise((resolve) => (onEnded = resolve)) };
    run.terminalId = this.terminals.startTask({
      name,
      replaces,
      work: ({ signal, print, exec }) =>
        recipe.run({
          root,
          work,
          settings: configuration.settings,
          args,
          cwd,
          env,
          signal,
          print,
          exec: async (command) => {
            signal.throwIfAborted();
            const code = await exec({ ...command, env: command.env ?? {} });
            if (!program && signal.aborted) throw signal.reason;
            return code;
          },
          started: () => {
            program = true;
            if (run.state === 'building') run.state = 'running';
          },
        }),
      onEnd: (code) => {
        Object.assign(run, { state: 'ended', exitCode: code });
        onEnded();
      },
      restart: async () => (await this.start(id)).terminalId,
    }).id;
    this.runs.set(id, run);
    return { configurationId: id, terminalId: run.terminalId, state: run.state, exitCode: run.exitCode };
  }

  private readEnvFile(root: string, file: string): Record<string, string> {
    if (!file) return {};
    const full = path.resolve(root, file);
    try {
      return parseEnvFile(fs.readFileSync(full, 'utf8'));
    } catch (error) {
      throw new BadRequestException(`The file with environment variables cannot be read: ${(error as NodeJS.ErrnoException).code === 'ENOENT' ? `${full} was not found.` : messageOf(error)}`);
    }
  }

  /** Forgets runs whose terminal was closed. */
  private active(id: string): Running | null {
    const run = this.runs.get(id);
    if (run && !this.terminals.has(run.terminalId) && run.state === 'ended') {
      this.runs.delete(id);
      return null;
    }
    return run ?? null;
  }

  private async end(run: Running): Promise<void> {
    if (run.state === 'ended') return;
    run.state = 'stopping';
    if (this.terminals.has(run.terminalId)) this.terminals.stopTask(run.terminalId);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new ConflictException('The program does not end. Stop it again, or end it with the task manager of the system.')), STOP_TIMEOUT_MS)));
    await Promise.race([run.ended, late]).finally(() => clearTimeout(timer));
  }

  private closeTerminal({ terminalId }: Running): void {
    if (this.terminals.has(terminalId)) this.terminals.close(terminalId);
  }

  private workFolder(id: string): string {
    return path.join(this.storage.getDataDirectory(), 'run', id);
  }

  // --- Storing ----------------------------------------------------------------

  private recipe(type: string): RunRecipe {
    const recipe = this.recipes.find((item) => item.type.id === type);
    if (!recipe) throw new NotFoundException(`Programs of the type "${type}" cannot be run with this version of the app.`);
    return recipe;
  }

  private row(id: string): RunRow {
    const row = this.db.prepare('SELECT * FROM run_configurations WHERE id = ?').get(id) as RunRow | undefined;
    if (!row) throw new NotFoundException('This run configuration is not there anymore.');
    return row;
  }

  private write(id: string, payload: RunConfigurationPayload): void {
    const { fields } = this.recipe(payload.type).type;
    const plain: Plain = { settings: {}, workingDirectory: payload.workingDirectory.trim(), envFile: payload.envFile.trim() };
    const hidden: Hidden = { args: payload.args.trim(), env: payload.env, settings: {} };
    for (const { name, label, kind, required } of fields) {
      const value: unknown = payload.settings[name] ?? '';
      if (typeof value !== 'string' || value.length > 20_000 || value.includes('\0')) throw new BadRequestException(`"${label}" is not valid.`);
      if (required && !value.trim()) throw new BadRequestException(`Enter "${label}".`);
      if (kind === 'lines') {
        this.readable(() => splitArguments(value));
        if (value.trim()) hidden.settings[name] = value.trim();
      } else plain.settings[name] = value.trim();
    }
    this.readable(() => splitArguments(payload.args));
    const secrets = hidden.args || hidden.env.length || Object.keys(hidden.settings).length ? this.vault.encrypt(JSON.stringify(hidden)) : '';
    if (!this.db.prepare('SELECT 1 FROM projects WHERE id = ?').get(payload.projectId)) throw new NotFoundException('The project is not in the list anymore.');
    this.db
      .prepare(
        `INSERT INTO run_configurations (id, project_id, type, name, settings_json, secrets_encrypted) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, settings_json = excluded.settings_json, secrets_encrypted = excluded.secrets_encrypted`,
      )
      .run(id, payload.projectId, payload.type, payload.name.trim(), JSON.stringify(plain), secrets);
  }

  private toConfiguration(row: RunRow): RunConfiguration {
    const { settings, workingDirectory, envFile } = JSON.parse(row.settings_json) as Plain;
    const hidden = row.secrets_encrypted ? (JSON.parse(this.vault.decrypt(row.secrets_encrypted)) as Hidden) : { args: '', env: [], settings: {} };
    return { id: row.id, projectId: row.project_id, type: row.type, name: row.name, settings: { ...settings, ...hidden.settings }, args: hidden.args, env: hidden.env, workingDirectory, envFile };
  }

  /** An error in what the user has typed. */
  private readable<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      throw error instanceof HttpException ? error : new BadRequestException(messageOf(error));
    }
  }
}
