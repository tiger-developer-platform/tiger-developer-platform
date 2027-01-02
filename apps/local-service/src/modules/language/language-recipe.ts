import type { LanguageServerType, LanguageSource } from '@tiger-developer-platform/contracts';

import type { Command } from '../../core/software/process';

/** How the server of one project is started. */
export interface LanguageLaunch {
  command: Command;
  initializationOptions: unknown;
  /** Answers to what the server asks for with "workspace/configuration", by section. */
  settings: Record<string, unknown>;
}

/**
 * One language server. Sessions, documents, the API and the editor know only this; a new
 * language adds its recipe to `LANGUAGE_RECIPES` (language-feature.module.ts).
 */
export interface LanguageRecipe {
  readonly type: LanguageServerType;
  /** Throws with a message for the user when it cannot be started. */
  launch(project: { id: string; root: string }): Promise<LanguageLaunch>;
  /** Removes what is kept of projects that are not in the list anymore. */
  cleanUp?(projectIds: ReadonlySet<string>): Promise<void>;
  /** Files the server has to be told about when another program changes them; it watches the others itself. */
  readonly watch?: RegExp;
  /** What the server is busy with, from a notification of its own. Undefined: nothing about that. */
  activity?(method: string, params: unknown): string | null | undefined;
  /** Reads code that is not in a file. */
  source?(uri: string, request: (method: string, params: unknown) => Promise<unknown>): Promise<LanguageSource | null>;
}

/** Injection token of the list of recipes. */
export const LANGUAGE_RECIPES = Symbol('LANGUAGE_RECIPES');
