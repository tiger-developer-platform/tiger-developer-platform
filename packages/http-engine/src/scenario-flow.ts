import { resolveVariables, type Variables } from './request.ts';

/*
 * Flow control of scenario steps: a condition that decides whether a step
 * runs, and retries until its checks pass.
 */

export type ConditionOperator = 'isSet' | 'isEmpty' | 'equals' | 'notEquals' | 'contains' | 'greaterThan' | 'lessThan';

/** Runs the step only when the variable meets the test. */
export interface StepCondition {
  variable: string;
  operator: ConditionOperator;
  /** Compared value ({{variables}} allowed); unused by isSet and isEmpty. */
  value: string;
}

export interface StepRetry {
  /** Tries in all (1: no retry). */
  attempts: number;
  /** Wait between tries, in ms. */
  intervalMs: number;
}

export const CONDITION_LABELS: Record<ConditionOperator, string> = {
  isSet: 'is set',
  isEmpty: 'is empty',
  equals: 'equals',
  notEquals: 'does not equal',
  contains: 'contains',
  greaterThan: 'is greater than',
  lessThan: 'is less than',
};

export const UNARY_CONDITIONS: ConditionOperator[] = ['isSet', 'isEmpty'];
export const MAX_ATTEMPTS = 100;
export const DEFAULT_RETRY: StepRetry = { attempts: 1, intervalMs: 1000 };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function createCondition(value: unknown): StepCondition | null {
  if (!isObject(value) || typeof value.variable !== 'string') return null;
  const operator = (Object.keys(CONDITION_LABELS) as ConditionOperator[]).find((item) => item === value.operator) ?? 'isSet';
  return { variable: value.variable, operator, value: typeof value.value === 'string' ? value.value : '' };
}

export function createRetry(value: unknown, maxInterval: number): StepRetry {
  if (!isObject(value)) return { ...DEFAULT_RETRY };
  const whole = (input: unknown, fallback: number, min: number, max: number) =>
    typeof input === 'number' && Number.isFinite(input) ? Math.min(max, Math.max(min, Math.round(input))) : fallback;
  return {
    attempts: whole(value.attempts, 1, 1, MAX_ATTEMPTS),
    intervalMs: whole(value.intervalMs, DEFAULT_RETRY.intervalMs, 0, maxInterval),
  };
}

/** "{{userId}} is set", "{{status}} equals done". */
export function describeCondition(condition: StepCondition): string {
  const subject = `{{${condition.variable.trim() || '?'}}}`;
  return UNARY_CONDITIONS.includes(condition.operator)
    ? `${subject} ${CONDITION_LABELS[condition.operator]}`
    : `${subject} ${CONDITION_LABELS[condition.operator]} ${condition.value}`;
}

const numeric = (text: string) => (text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : null);

/** Whether the step runs; a condition on no variable always holds. */
export function conditionHolds(condition: StepCondition | null, variables: Variables): boolean {
  const name = condition?.variable.trim();
  if (!condition || !name) return true;
  const actual = Object.prototype.hasOwnProperty.call(variables, name) ? variables[name] : undefined;
  const expected = resolveVariables(condition.value, variables);
  switch (condition.operator) {
    case 'isSet':
      return actual !== undefined && actual !== '';
    case 'isEmpty':
      return actual === undefined || actual === '';
    case 'equals':
    case 'notEquals': {
      const a = actual === undefined ? null : numeric(actual);
      const b = numeric(expected);
      const same = actual !== undefined && (a !== null && b !== null ? a === b : actual === expected);
      return condition.operator === 'equals' ? same : !same;
    }
    case 'contains':
      return actual !== undefined && actual.includes(expected);
    case 'greaterThan':
    case 'lessThan': {
      const a = actual === undefined ? null : numeric(actual);
      const b = numeric(expected);
      if (a === null || b === null) return false;
      return condition.operator === 'greaterThan' ? a > b : a < b;
    }
  }
}
