import type { ServerProgramSource } from '@tiger-developer-platform/contracts';

/** Where the program of a server comes from; what was entered for each is kept. */
export interface ProgramChoice {
  source: 'version' | 'archive' | 'home';
  version: string;
  archive: string;
  home: string;
}

export const sourceOf = ({ source, ...values }: ProgramChoice): ServerProgramSource => ({ [source]: values[source].trim() });
