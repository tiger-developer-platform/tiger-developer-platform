import type { LoadMetric, LoadPlanConfig, LoadProfile, LoadStage, LoadThreshold } from '@tiger-developer-platform/contracts';

import { newId } from './request.ts';

/*
 * Load test plans: how many virtual users run a scenario over time, and the
 * thresholds the run must meet.
 */

/** Most virtual users at once (one process sends everything). */
export const MAX_USERS = 2000;
/** Longest run: 24 hours. */
export const MAX_SECONDS = 24 * 60 * 60;
export const MAX_STAGES = 20;
export const MAX_THINK_MS = 60_000;

export const METRIC_LABELS: Record<LoadMetric, string> = {
  avg: 'Average time',
  p50: 'Median (p50)',
  p90: 'p90 time',
  p95: 'p95 time',
  p99: 'p99 time',
  max: 'Slowest time',
  errorRate: 'Failed requests',
  failedChecks: 'Failed checks',
  rps: 'Requests per second',
};

/** Unit of a metric's value. */
export const metricUnit = (metric: LoadMetric) => (metric === 'errorRate' || metric === 'failedChecks' ? '%' : metric === 'rps' ? '/s' : 'ms');

export const DEFAULT_LOAD_CONFIG: LoadPlanConfig = {
  profile: { kind: 'constant', users: 10, seconds: 60 },
  thinkTime: { minMs: 500, maxMs: 1500 },
  thresholds: [],
  environment: 'none',
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const whole = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

export const createStage = (value: unknown = {}): LoadStage => {
  const stage = isObject(value) ? value : {};
  return { seconds: whole(stage.seconds, 1, MAX_SECONDS, 30), users: whole(stage.users, 0, MAX_USERS, 10) };
};

export function createProfile(value: unknown): LoadProfile {
  const profile = isObject(value) ? value : {};
  if (profile.kind === 'ramping') {
    const stages = (Array.isArray(profile.stages) ? profile.stages : []).slice(0, MAX_STAGES).map(createStage);
    return { kind: 'ramping', startUsers: whole(profile.startUsers, 0, MAX_USERS, 0), stages: stages.length ? stages : [createStage()] };
  }
  return { kind: 'constant', users: whole(profile.users, 1, MAX_USERS, 10), seconds: whole(profile.seconds, 1, MAX_SECONDS, 60) };
}

const METRICS = Object.keys(METRIC_LABELS) as LoadMetric[];

export const createThreshold = (value: unknown = {}): LoadThreshold => {
  const threshold = isObject(value) ? value : {};
  const metric = METRICS.find((item) => item === threshold.metric) ?? 'p95';
  return {
    id: typeof threshold.id === 'string' && threshold.id ? threshold.id : newId(),
    enabled: threshold.enabled !== false,
    metric,
    stepId: typeof threshold.stepId === 'string' && threshold.stepId ? threshold.stepId : null,
    operator: threshold.operator === 'above' ? 'above' : 'below',
    value: typeof threshold.value === 'number' && Number.isFinite(threshold.value) && threshold.value >= 0 ? threshold.value : metric === 'errorRate' ? 1 : 500,
    abort: threshold.abort === true,
  };
};

/** A stored plan config (unknown shapes replaced by defaults, numbers kept in range). */
export function createLoadConfig(value: unknown = {}): LoadPlanConfig {
  const config = isObject(value) ? value : {};
  const think = isObject(config.thinkTime) ? config.thinkTime : {};
  const minMs = whole(think.minMs, 0, MAX_THINK_MS, DEFAULT_LOAD_CONFIG.thinkTime.minMs);
  return {
    profile: config.profile === undefined ? DEFAULT_LOAD_CONFIG.profile : createProfile(config.profile),
    thinkTime: { minMs, maxMs: Math.max(minMs, whole(think.maxMs, 0, MAX_THINK_MS, Math.max(minMs, DEFAULT_LOAD_CONFIG.thinkTime.maxMs))) },
    thresholds: (Array.isArray(config.thresholds) ? config.thresholds : []).slice(0, 50).map(createThreshold),
    environment: typeof config.environment === 'string' && config.environment ? config.environment : 'none',
  };
}

/** How long a profile runs, in seconds. */
export const profileSeconds = (profile: LoadProfile) =>
  profile.kind === 'constant' ? profile.seconds : profile.stages.reduce((total, stage) => total + stage.seconds, 0);

/** The most users a profile reaches. */
export const peakUsers = (profile: LoadProfile) =>
  profile.kind === 'constant' ? profile.users : Math.max(profile.startUsers, ...profile.stages.map((stage) => stage.users));

/** Users that should run `seconds` into the run (ramps are linear). */
export function usersAt(profile: LoadProfile, seconds: number): number {
  if (profile.kind === 'constant') return seconds < profile.seconds ? profile.users : 0;
  let from = profile.startUsers;
  let start = 0;
  for (const stage of profile.stages) {
    if (seconds < start + stage.seconds) return Math.round(from + ((stage.users - from) * (seconds - start)) / stage.seconds);
    from = stage.users;
    start += stage.seconds;
  }
  return 0;
}

/** "p95 time of Log in below 500 ms". */
export function describeThreshold(threshold: LoadThreshold, stepName: (stepId: string) => string | null): string {
  const scope = threshold.stepId ? ` of ${stepName(threshold.stepId) ?? 'a deleted step'}` : '';
  const unit = metricUnit(threshold.metric);
  return `${METRIC_LABELS[threshold.metric]}${scope} ${threshold.operator} ${threshold.value}${unit === 'ms' ? ' ms' : unit}`;
}
