import type { AiRequestChange, HttpMethod } from '@tiger-developer-platform/contracts';
import {
  carriedFields,
  HTTP_METHODS,
  multipartRow,
  keyValue,
  NO_AUTH,
  paramsFromUrl,
  resolveVariables,
  urlWithParams,
  withScheme,
  type BodyMode,
  type HttpRequestDraft,
  type KeyValue,
  type RequestAuth,
  type Variables,
} from '@tiger-developer-platform/http-engine/request';
import { OPERATOR_LABELS, type TestOperator, type TestRow } from '@tiger-developer-platform/http-engine/tests';

import { checkId, maskPlaceholders, type AiReport } from './ai-report.ts';

/** What the proposed changes are applied with. */
export interface ChangeContext {
  report: AiReport;
  inheritedAuth: RequestAuth | null;
  variables: Variables;
}

export interface ProposedChange {
  change: AiRequestChange;
  /** Changes to checks are kept apart: they change what counts as a success. */
  group: 'request' | 'checks';
  label: string;
  /** null: not there before, or not there after. Secrets are shown as dots. */
  before: string | null;
  after: string | null;
  /** Why it cannot be applied. */
  problem: string | null;
  warning: string | null;
}

const BODY_MODES: BodyMode[] = ['none', 'json', 'text', 'form', 'multipart', 'graphql'];
const AUTH_TYPES = ['none', 'inherit', 'bearer', 'basic', 'apikey'] as const;
const AUTH_FIELDS = ['token', 'username', 'password', 'keyName', 'keyValue'] as const;

const sameHeader = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Sets or turns off the rows of a name. */
function changeRows<T extends KeyValue>(rows: T[], change: AiRequestChange, value: string, create: () => T, same = (a: string, b: string) => a === b): T[] {
  const name = change.name.trim();
  if (!name || /[\r\n]/.test(name)) throw new Error('It has no usable name.');
  const matches = rows.filter((row) => same(row.name, name));
  if (change.action === 'remove') {
    if (!matches.some((row) => row.enabled)) throw new Error(`"${name}" is not in the request.`);
    return rows.map((row) => (matches.includes(row) ? { ...row, enabled: false } : row));
  }
  const target = matches.find((row) => row.enabled) ?? matches[0];
  return target ? rows.map((row) => (row === target ? { ...row, value, enabled: true } : row)) : [...rows, create()];
}

const checkIndex = (request: HttpRequestDraft, id: string) => {
  const index = request.tests.findIndex((_row, at) => checkId(at) === id);
  if (index === -1) throw new Error('The check does not exist.');
  return index;
};

/** The auth a change starts from: editing one field of inherited auth copies it into the request. */
const ownAuth = (request: HttpRequestDraft, inherited: RequestAuth | null): RequestAuth =>
  request.auth.type === 'inherit' ? (inherited ?? NO_AUTH) : request.auth;

/** The request with one change made; throws with the reason when it cannot be. */
export function applyChange(request: HttpRequestDraft, change: AiRequestChange, context: ChangeContext): HttpRequestDraft {
  const { report } = context;
  if (change.action === 'remove' && !['header', 'param', 'form'].includes(change.kind)) throw new Error('This cannot be removed.');
  const value = change.action === 'remove' ? '' : report.hider.restore(change.value);
  switch (change.kind) {
    case 'method': {
      const method = value.trim().toUpperCase() as HttpMethod;
      if (!HTTP_METHODS.includes(method)) throw new Error(`"${value}" is not a supported method.`);
      return { ...request, method };
    }
    case 'url': {
      const url = value.trim();
      if (!url || /\s/.test(resolveVariables(url, {}).replace(/\{\{[^{}]*\}\}/g, ''))) throw new Error('It is not an address.');
      return { ...request, url, params: paramsFromUrl(url, request.params) };
    }
    case 'header':
      if (/[\r\n]/.test(value)) throw new Error('A header value cannot have line breaks.');
      return { ...request, headers: changeRows(request.headers, change, value, () => keyValue(change.name.trim(), value), sameHeader) };
    case 'param': {
      const params = changeRows(request.params, change, value, () => keyValue(change.name.trim(), value));
      return { ...request, params, url: urlWithParams(request.url, params) };
    }
    case 'form':
      if (request.bodyMode === 'multipart') {
        const name = change.name.trim();
        if (change.action === 'set' && request.multipart.some((row) => row.name === name && row.kind === 'file')) throw new Error('File fields cannot be filled in this way.');
        return { ...request, multipart: changeRows(request.multipart, change, value, () => multipartRow(name, value)) };
      }
      return { ...request, form: changeRows(request.form, change, value, () => keyValue(change.name.trim(), value)) };
    case 'bodyMode': {
      const bodyMode = BODY_MODES.find((mode) => mode === value.trim());
      if (!bodyMode) throw new Error(`"${value}" is not a body type.`);
      return { ...request, bodyMode, ...carriedFields(request, bodyMode) };
    }
    case 'body': {
      if (report.bodyIncomplete) throw new Error('The whole body was not shared, so it cannot be replaced.');
      const bodyMode = request.bodyMode === 'json' || request.bodyMode === 'text' ? request.bodyMode : /^\s*[[{]/.test(value) ? 'json' : 'text';
      return { ...request, bodyMode, body: value };
    }
    case 'graphqlQuery':
    case 'graphqlVariables': {
      if (report.bodyIncomplete) throw new Error('The whole query was not shared, so it cannot be replaced.');
      if (request.bodyMode !== 'graphql') throw new Error('The request has no GraphQL body.');
      return { ...request, graphql: { ...request.graphql, [change.kind === 'graphqlQuery' ? 'query' : 'variables']: value } };
    }
    case 'auth': {
      const auth = ownAuth(request, context.inheritedAuth);
      if (change.name === 'type') {
        const type = AUTH_TYPES.find((known) => known === value.trim());
        if (!type) throw new Error(`"${value}" cannot be set up this way.`);
        return { ...request, auth: { ...auth, type } };
      }
      if (change.name === 'keyIn') {
        if (value !== 'header' && value !== 'query') throw new Error('An API key goes in a header or the query.');
        return { ...request, auth: { ...auth, keyIn: value } };
      }
      const field = AUTH_FIELDS.find((known) => known === change.name);
      if (!field) throw new Error(`"${change.name}" is not an auth setting.`);
      return { ...request, auth: { ...auth, [field]: value } };
    }
    case 'option': {
      const { options } = request;
      if (change.name === 'followRedirects' && (value === 'true' || value === 'false')) return { ...request, options: { ...options, followRedirects: value === 'true' } };
      if (change.name === 'httpVersion' && (value === 'http1' || value === 'auto')) return { ...request, options: { ...options, httpVersion: value } };
      const seconds = Number(value);
      if (change.name === 'timeoutSeconds' && Number.isInteger(seconds) && seconds >= 1 && seconds <= 600) return { ...request, options: { ...options, timeoutSeconds: seconds } };
      // Settings such as "accept any certificate" are for the user to decide.
      throw new Error('This setting cannot be changed this way.');
    }
    case 'checkExpected':
    case 'checkPath':
    case 'checkOperator': {
      const index = checkIndex(request, change.name);
      let patch: Partial<TestRow>;
      if (change.kind === 'checkOperator') {
        if (!Object.hasOwn(OPERATOR_LABELS, value)) throw new Error(`"${value}" is not a comparison.`);
        patch = { operator: value as TestOperator };
      } else patch = change.kind === 'checkExpected' ? { expected: value } : { path: value };
      return { ...request, tests: request.tests.map((row, at) => (at === index ? { ...row, ...patch } : row)) };
    }
  }
}

const hostOf = (url: string, variables: Variables): string | null => {
  try {
    return new URL(withScheme(resolveVariables(url, variables))).host;
  } catch {
    return null;
  }
};

/** The value a change replaces, with secrets as placeholders. */
function currentValue(request: HttpRequestDraft, change: AiRequestChange, context: ChangeContext): string | null {
  const { hider } = context.report;
  const row = (rows: KeyValue[], same = (a: string, b: string) => a === b) => {
    const found = rows.find((item) => item.enabled && same(item.name, change.name.trim()));
    return found ? hider.named(found.name, found.value) : null;
  };
  switch (change.kind) {
    case 'method':
      return request.method;
    case 'url':
      return hider.text(request.url);
    case 'header':
      return row(request.headers, sameHeader);
    case 'param':
      return row(request.params);
    case 'form':
      return row(request.bodyMode === 'multipart' ? request.multipart : request.form);
    case 'bodyMode':
      return request.bodyMode;
    case 'body':
      return hider.text(request.body);
    case 'graphqlQuery':
      return hider.text(request.graphql.query);
    case 'graphqlVariables':
      return hider.text(request.graphql.variables);
    case 'auth': {
      if (change.name === 'type') return request.auth.type;
      const value = String(ownAuth(request, context.inheritedAuth)[change.name as keyof RequestAuth] ?? '');
      return ['token', 'password', 'keyValue'].includes(change.name) ? hider.hide(value) : value;
    }
    case 'option':
      return String(request.options[change.name as keyof HttpRequestDraft['options']] ?? '');
    case 'checkExpected':
    case 'checkPath':
    case 'checkOperator': {
      const check = request.tests.find((_row, at) => checkId(at) === change.name);
      if (!check) return null;
      return change.kind === 'checkExpected' ? hider.named(check.path, check.expected) : change.kind === 'checkPath' ? check.path : check.operator;
    }
  }
}

function labelOf(change: AiRequestChange): string {
  const names: Record<AiRequestChange['kind'], string> = {
    method: 'Method',
    url: 'Address',
    header: `Header ${change.name}`,
    param: `Parameter ${change.name}`,
    form: `Form field ${change.name}`,
    bodyMode: 'Body type',
    body: 'Body',
    graphqlQuery: 'GraphQL query',
    graphqlVariables: 'GraphQL variables',
    auth: `Auth ${change.name}`,
    option: `Setting ${change.name}`,
    checkExpected: `Check ${change.name.replace(/^t/, '')}: expected value`,
    checkPath: `Check ${change.name.replace(/^t/, '')}: path`,
    checkOperator: `Check ${change.name.replace(/^t/, '')}: comparison`,
  };
  return names[change.kind];
}

/** The proposed changes as shown to the user, each checked against the request on its own. */
export function describeChanges(request: HttpRequestDraft, changes: AiRequestChange[], context: ChangeContext): ProposedChange[] {
  return changes.map((change) => {
    let problem: string | null = null;
    let warning: string | null = null;
    try {
      const next = applyChange(request, change, context);
      if (JSON.stringify(next) === JSON.stringify(request)) problem = 'The request already has this.';
      const [from, to] = [hostOf(request.url, context.variables), hostOf(next.url, context.variables)];
      if (from !== to) warning = `The request, with its credentials, would go to another host: ${to ?? 'unknown'} instead of ${from ?? 'unknown'}.`;
    } catch (error) {
      problem = (error as Error).message;
    }
    const before = currentValue(request, change, context);
    return {
      change,
      group: change.kind.startsWith('check') ? 'checks' : 'request',
      label: labelOf(change),
      before: before === null ? null : maskPlaceholders(before),
      after: change.action === 'remove' ? null : maskPlaceholders(change.value),
      problem,
      warning,
    };
  });
}

/** Changes chosen at first: those of the request that raise no question. */
export const defaultSelection = (proposed: ProposedChange[]) =>
  new Set(proposed.flatMap((item, index) => (!item.problem && !item.warning && item.group === 'request' ? [index] : [])));

export const applyChanges = (request: HttpRequestDraft, changes: AiRequestChange[], context: ChangeContext) =>
  changes.reduce((next, change) => applyChange(next, change, context), request);
