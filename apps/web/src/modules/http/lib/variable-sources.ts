import type { HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

/** Where a {{variable}} gets its value. */
export type VariableOrigin = 'environment' | 'collection';

export interface VariableSource {
  value: string;
  secret: boolean;
  origin: VariableOrigin;
  /** True when the environment value hides one the collection also defines. */
  overrides: boolean;
}

type VariableList = Array<Pick<HttpEnvironmentVariable, 'name' | 'value' | 'enabled'> & { secret?: boolean }>;

/**
 * The value and origin of every variable a request can use: the collection's,
 * then the active environment's, which win (the same order as sending).
 */
export function variableSources(collection: VariableList | null | undefined, environment: VariableList | null | undefined): Record<string, VariableSource> {
  const sources: Record<string, VariableSource> = {};
  const add = (variables: VariableList | null | undefined, origin: VariableOrigin) => {
    for (const variable of variables ?? []) {
      const name = variable.name.trim();
      if (!variable.enabled || !name) continue;
      const overrides = origin === 'environment' && sources[name]?.origin === 'collection';
      sources[name] = { value: variable.value, secret: variable.secret ?? false, origin, overrides: overrides || (sources[name]?.overrides ?? false) };
    }
  };
  add(collection, 'collection');
  add(environment, 'environment');
  return sources;
}

export interface VariableSpan {
  name: string;
  /** Index of the first "{". */
  start: number;
  /** Index after the last "}". */
  end: number;
}

const VARIABLE = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

/** The {{variable}} references of a text, in order. */
export function variableSpans(text: string): VariableSpan[] {
  return [...text.matchAll(VARIABLE)].map((match) => ({ name: match[1], start: match.index, end: match.index + match[0].length }));
}

/** The reference that covers the character at an index, if any. */
export function variableAt(text: string, index: number): VariableSpan | null {
  return variableSpans(text).find((span) => index >= span.start && index < span.end) ?? null;
}
