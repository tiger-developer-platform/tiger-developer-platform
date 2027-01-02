import type { RunSettings, RunTarget, RunType, Toolchain, ToolchainReleases, Toolchains } from '@tiger-developer-platform/contracts';

/** A program to run in the terminal of the run. */
export interface RunCommand {
  file: string;
  args: string[] | string;
  cwd: string;
  /** In addition to the environment of a terminal. */
  env?: Record<string, string>;
}

/** One run, as its recipe sees it. */
export interface RunContext {
  /** Folder of the project. */
  root: string;
  /** Folder of the app for what this configuration needs, such as compiled files. It is there, and keeps what is in it. */
  work: string;
  settings: RunSettings;
  args: string[];
  cwd: string;
  /** What the user has set for the program. */
  env: Record<string, string>;
  /** Writes a line in the terminal. */
  print: (text: string) => void;
  /** Runs a program to its end, and gives its exit code. Throws when the run was stopped. */
  exec: (command: RunCommand) => Promise<number>;
  /** What comes now is the program itself, not its build. */
  started: () => void;
  signal: AbortSignal;
}

/** Finds, downloads and checks what runs the programs of a type. */
export interface ToolchainProvider {
  list(): Promise<Toolchains>;
  releases(): Promise<ToolchainReleases>;
  /** Goes on after the answer; `list` tells how far it is. */
  download(release: string): void;
  cancel(release: string): void;
  /** What is in a folder of the user; throws when it is something else. */
  check(folder: string): Promise<Toolchain>;
  /** Deletes one that the app has downloaded. */
  remove(home: string): Promise<void>;
}

/**
 * One kind of program that can be run. Configurations, environment, terminal, the API and
 * the screens know only this; a new language adds its recipe to `RUN_RECIPES`
 * (run-feature.module.ts). Errors are thrown with a message the user can act on.
 */
export interface RunRecipe {
  readonly type: RunType;
  /** What can be run in a project, or only in one of its files. */
  targets(root: string, file?: string): Promise<RunTarget[]>;
  /** Builds the program if it has to be, and runs it. Gives its exit code. */
  run(context: RunContext): Promise<number>;
  readonly toolchains?: ToolchainProvider;
}

/** Injection token of the list of recipes. */
export const RUN_RECIPES = Symbol('RUN_RECIPES');
