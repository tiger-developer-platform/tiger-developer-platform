import type { DatabaseType, HttpSendResponse, QueryResult } from '@tiger-developer-platform/contracts';

import { generatedVariable } from './generated.ts';
import { parameterLiteral } from './queryParameters.ts';
import { fillVariables, type Variables } from './request.ts';

/*
 * Database steps of test scenarios: a query on a saved connection whose
 * result is checked like a response (row count, JSON paths into the rows).
 */

/** The name of a database step without a label: the first line of its query. */
export const queryTitle = (query: string) =>
  query
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('--') && !line.startsWith('//')) ?? '';

/** Rows of a query result kept in a step result. */
export const RESULT_ROW_LIMIT = 100;
/** Rows a query step reads. */
export const QUERY_MAX_ROWS = 1000;

const PLACEHOLDER = /^\{\{\s*([^{}\s][^{}]*?)\s*\}\}/;

/** The value as a literal outside quotes: numbers as they are, anything else as a string. */
function literal(value: string, type: DatabaseType | null, name: string): string {
  if (type !== 'mongodb') return parameterLiteral({ type: 'auto', value }, type, name);
  const trimmed = value.trim();
  return /^-?\d+(\.\d+)?$/.test(trimmed) && !/^-?0\d/.test(trimmed) ? trimmed : JSON.stringify(value);
}

/** The value written inside a string literal that starts with `quote`. */
function inString(value: string, quote: string, type: DatabaseType | null): string {
  if (type === 'mongodb') return value.replace(/\\/g, '\\\\').replace(quote === '"' ? /"/g : /'/g, `\\${quote}`).replace(/\n/g, '\\n');
  let escaped = value.replace(/'/g, "''");
  if (type === 'mysql' || type === 'mariadb') escaped = escaped.replace(/\\/g, '\\\\');
  return escaped;
}

/**
 * The query with each {{variable}} written in: inside a string literal
 * ('%{{name}}%') as escaped text, elsewhere as a literal (numbers as they
 * are, other values quoted and escaped). Placeholders in comments are left
 * alone. Unknown variables are an error, so no placeholder reaches the
 * database.
 */
export function fillQueryVariables(query: string, variables: Variables, type: DatabaseType | null): string {
  const mongo = type === 'mongodb';
  // Characters that open a string: SQL ' (and " for MongoDB's JavaScript); SQL's "name" is an identifier.
  const quotes = mongo ? ['"', "'", '`'] : ["'"];
  let output = '';
  let quote: string | null = null;
  let index = 0;
  while (index < query.length) {
    const char = query[index];
    const rest = query.slice(index);
    if (rest.startsWith('{{')) {
      const match = PLACEHOLDER.exec(rest);
      if (match) {
        const name = match[1];
        const value = Object.prototype.hasOwnProperty.call(variables, name) ? fillVariables(variables[name], variables) : generatedVariable(name)?.generate();
        if (value === undefined) throw new Error(`The variable "${name}" is not defined.`);
        output += quote ? inString(value, quote, type) : literal(value, type, name);
        index += match[0].length;
        continue;
      }
    }
    if (quote) {
      if (mongo && char === '\\') {
        output += query.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (char === quote) {
        // SQL doubles a quote to escape it.
        if (!mongo && query[index + 1] === quote) {
          output += char + char;
          index += 2;
          continue;
        }
        quote = null;
      }
      output += char;
      index += 1;
      continue;
    }
    if (quotes.includes(char)) {
      quote = char;
      output += char;
      index += 1;
      continue;
    }
    const comment = (mongo ? rest.startsWith('//') : rest.startsWith('--')) ? '\n' : rest.startsWith('/*') ? '*/' : null;
    if (comment) {
      const close = query.indexOf(comment, index + 2);
      const stop = close === -1 ? query.length : close + comment.length;
      output += query.slice(index, stop);
      index = stop;
      continue;
    }
    output += char;
    index += 1;
  }
  return output;
}

/** The result as a response, so checks and saves read it: the rows as a JSON body, the row count as status. */
export function queryResponse(result: QueryResult): HttpSendResponse {
  const body = JSON.stringify(result.rows);
  return {
    status: result.rowCount,
    statusText: '',
    url: '',
    headers: [],
    contentType: 'application/json',
    body,
    bodyEncoding: 'text',
    size: body.length,
    truncated: false,
    headersMs: result.durationMs,
    totalMs: result.durationMs,
  };
}

/** What a step result keeps of a query. */
export interface ResultQuery {
  connectionName: string;
  /** The query as run (variables filled in). */
  query: string;
  columns: string[];
  /** At most RESULT_ROW_LIMIT rows. */
  rows: Record<string, unknown>[];
  /** Rows returned for reads, rows affected for writes. */
  rowCount: number;
  /** More rows than kept here (or than the database returned). */
  cut: boolean;
}

export function keptQuery(connectionName: string, query: string, result: QueryResult): ResultQuery {
  return {
    connectionName,
    query,
    columns: result.columns,
    rows: result.rows.slice(0, RESULT_ROW_LIMIT),
    rowCount: result.rowCount,
    cut: result.truncated || result.rows.length > RESULT_ROW_LIMIT,
  };
}
