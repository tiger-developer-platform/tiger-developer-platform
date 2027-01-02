import type { ServerConnectionDetail, ServerLogLevel, ServerProduct, ServerSettings } from '@tiger-developer-platform/contracts';

/** A file to download, with the checksum its publisher gives. */
export interface ServerArtifact {
  url: string;
  /** Tried when the file is not at `url` (any more). */
  fallbackUrl?: string;
  file: string;
  checksum: { algorithm: 'sha256' | 'sha512'; value: string };
}

/** Reads a small text from the internet, through the app's proxy. */
export type ReadText = (url: string, signal?: AbortSignal) => Promise<string>;

/** A program to run, without a shell. */
export interface ServerCommand {
  file: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

/** A program that a server needs next to it. It is started before the server, and stopped after it. */
export interface ServerCompanion {
  name: string;
  command: ServerCommand;
  /** The server is started once this port is open. */
  port: number;
  /** What to wait for after that. */
  settled?: () => Promise<void>;
}

/** One server, as its recipe sees it. */
export interface ServerContext {
  version: string;
  /** Folder of the program's files; shared with other servers, or an installation of the user, so nothing is written there. */
  home: string;
  /** Folder of this server alone: its configuration and log, and its data in `data`. */
  directory: string;
  port: number;
  /** All fields of the recipe, secrets included. */
  settings: ServerSettings;
  extra: string;
  /** Runs a tool of the server to its end and gives its output, which also goes to the log; throws when it fails. */
  run(command: ServerCommand, options?: { quiet?: boolean }): Promise<string>;
  freePort(): Promise<number>;
  signal: AbortSignal;
}

/**
 * One kind of server. Downloading, checking, unpacking, running, logs, the API and the
 * screens know only this; a new server adds its recipe to `SERVER_RECIPES`
 * (servers-feature.module.ts).
 *
 * A server listens only on 127.0.0.1 unless the user's own configuration lines say
 * otherwise. Errors are thrown with a message the user can act on.
 */
export interface ServerRecipe {
  readonly product: Omit<ServerProduct, 'suggestedPort'>;
  readonly defaultPort: number;
  /** Names in the user's own configuration lines that would break the server; the app sets them. */
  readonly reserved: string[];
  /** The versions that can be installed here, the newest first. */
  versions(read: ReadText): Promise<string[]>;
  artifact(version: string, read: ReadText): Promise<ServerArtifact>;
  /** The version of the program in a folder; null when it is something else. Throws when the app cannot run it. */
  inspect(home: string): Promise<string | null>;
  /** Before every start: writes the configuration, and sets up the data the first time. Gives what has to run next to the server, if anything. */
  prepare(context: ServerContext): Promise<ServerCompanion | void>;
  command(context: ServerContext): ServerCommand;
  /** Asked once the port is open; true when the server answers. */
  ready?(context: ServerContext): Promise<boolean>;
  /** The signal that stops it in an orderly way; Windows has none, there `stop` is used if there is one. */
  readonly stopSignal: 'SIGTERM' | 'SIGINT';
  stop?(context: ServerContext): ServerCommand;
  /** The level a log line starts; null: it goes on with the one before. */
  levelOf: (line: string) => ServerLogLevel | null;
  connection(server: { port: number; settings: ServerSettings }): ServerConnectionDetail[];
}

/** Injection token of the list of recipes. */
export const SERVER_RECIPES = Symbol('SERVER_RECIPES');
