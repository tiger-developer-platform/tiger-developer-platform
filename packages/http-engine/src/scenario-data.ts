import { detectDelimiter, parseCsv } from './csv.ts';
import type { Variables } from './request.ts';

/*
 * Data of test scenarios: each row is one run of the steps, with the row's
 * columns as variables. Reading files from disk is left to the caller.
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

// ---------------------------------------------------------------------------
// Data files
// ---------------------------------------------------------------------------

/** A JSON value as a variable: strings as they are, anything else as JSON. */
const cellText = (value: unknown) => (typeof value === 'string' ? value : value === null || value === undefined ? '' : JSON.stringify(value));

function tooMany(count: number) {
  if (count > MAX_DATA_ROWS) throw new Error(`The file has ${count} rows; a scenario can use at most ${MAX_DATA_ROWS}.`);
}

function fromJson(fileName: string, text: string): ScenarioData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`The file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (!Array.isArray(parsed) || !parsed.every(isObject)) throw new Error('A JSON data file must be an array of objects, one per iteration.');
  tooMany(parsed.length);
  const columns: string[] = [];
  for (const row of parsed) for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  const rows = parsed.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, cellText(value)])));
  return { fileName, columns, rows };
}

function fromCsv(fileName: string, text: string): ScenarioData {
  const lines = parseCsv(text, detectDelimiter(text)).filter((line) => line.some((cell) => cell.trim() !== ''));
  if (!lines.length) throw new Error('The file is empty.');
  const columns = lines[0].map((name) => name.trim());
  if (columns.some((name) => !name)) throw new Error('Every column needs a name in the first row.');
  const duplicate = columns.find((name, index) => columns.indexOf(name) !== index);
  if (duplicate) throw new Error(`The column "${duplicate}" appears twice.`);
  tooMany(lines.length - 1);
  const rows = lines.slice(1).map((line) => Object.fromEntries(columns.map((name, index) => [name, line[index] ?? ''])));
  return { fileName, columns, rows };
}

/** Reads a CSV (any common delimiter, first row as column names) or JSON (array of objects) data file. */
export function parseDataFile(fileName: string, text: string): ScenarioData {
  const body = text.replace(/^\uFEFF/, '');
  const data = /\.json$/i.test(fileName) || /^\s*\[/.test(body) ? fromJson(fileName, body) : fromCsv(fileName, body);
  if (!data.rows.length) throw new Error('The file has no data rows.');
  return data;
}

// ---------------------------------------------------------------------------
// CSV Data Sets of JMeter
// ---------------------------------------------------------------------------

/** A CSV Data Set Config of a JMeter test plan. */
export interface DataSetConfig {
  name: string;
  /** Name of the file it reads, without its folder. */
  fileName: string;
  /** Names of the columns (null: they are in the first line of the file). */
  columns: string[] | null;
  delimiter: string;
  /** Leaves out the first line (only when the columns are named). */
  skipFirst: boolean;
  /** Values may be in quotes. */
  quoted: boolean;
  /** Starts over at the end of the file; otherwise the users stop there. */
  recycle: boolean;
}

/** Reads the file of a data set the way JMeter does; `total` counts the rows before the limit. */
export function parseDataSet(config: DataSetConfig, fileName: string, source: string): { data: ScenarioData; total: number } {
  const text = source.replace(/^\uFEFF/, '');
  const lines = (config.quoted ? parseCsv(text, config.delimiter) : text.split(/\r\n|\r|\n/).map((line) => line.split(config.delimiter))).filter((line) => line.some((cell) => cell !== ''));
  const columns = (config.columns ?? lines[0] ?? []).map((name) => name.trim());
  if (!columns.some(Boolean)) throw new Error('The file is empty.');
  const rows = lines.slice(config.columns && !config.skipFirst ? 0 : 1);
  if (!rows.length) throw new Error('The file has no data rows.');
  // JMeter skips a column without a name.
  const named = columns.flatMap((name, index) => (name && columns.indexOf(name) === index ? [{ name, index }] : []));
  return {
    data: { fileName, columns: named.map(({ name }) => name), rows: rows.slice(0, MAX_DATA_ROWS).map((line) => Object.fromEntries(named.map(({ name, index }) => [name, line[index] ?? '']))) },
    total: rows.length,
  };
}

/** One data file of several data sets: each run takes the next row of every one. A set that starts over is repeated; one that does not ends the data. */
export function joinDataSets(sets: Array<{ data: ScenarioData; recycle: boolean }>): ScenarioData | null {
  if (!sets.length) return null;
  const ending = sets.filter((set) => !set.recycle).map((set) => set.data.rows.length);
  const count = ending.length ? Math.min(...ending) : Math.max(...sets.map((set) => set.data.rows.length));
  return {
    fileName: sets.map((set) => set.data.fileName).join(', '),
    columns: [...new Set(sets.flatMap((set) => set.data.columns))],
    rows: Array.from({ length: count }, (_, index) => Object.assign({}, ...sets.map(({ data }) => data.rows[index % data.rows.length])) as Variables),
  };
}
