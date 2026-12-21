import type { Variables } from './request.ts';

/*
 * Data of test scenarios: each row is one run of the steps, with the row's
 * columns as variables. Reading files is left to the app.
 */

export interface ScenarioData {
  /** Name of the file it was read from. */
  fileName: string;
  columns: string[];
  rows: Variables[];
}

/** Rows a data file may have (one iteration each). */
export const MAX_DATA_ROWS = 1000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Stored data (unknown shapes dropped). */
export function createData(value: unknown): ScenarioData | null {
  if (!isObject(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return null;
  const columns = value.columns.filter((name): name is string => typeof name === 'string');
  const rows = value.rows
    .filter(isObject)
    .slice(0, MAX_DATA_ROWS)
    .map((row) => Object.fromEntries(columns.map((name) => [name, typeof row[name] === 'string' ? row[name] : ''])));
  if (!columns.length || !rows.length) return null;
  return { fileName: typeof value.fileName === 'string' ? value.fileName : 'data', columns, rows };
}
