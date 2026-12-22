import type { LoadIssue, LoadPoint, LoadStats, LoadStepStats, LoadThreshold, LoadThresholdResult } from '@tiger-developer-platform/contracts';

import { describeThreshold } from './load.ts';
import { failedResult, type ScenarioStepResult } from './scenario.ts';

/*
 * Metrics of a load run: response times in log-scale buckets (about 2%
 * precision, fixed memory whatever the run's length), per step, overall and
 * per second.
 */

const RATIO = Math.log(1.02);
/** Bucket of a time in ms (0 for under 1 ms). */
const bucketOf = (ms: number) => (ms < 1 ? 0 : 1 + Math.floor(Math.log(ms) / RATIO));
/** The middle of a bucket, in ms. */
const bucketValue = (bucket: number) => (bucket === 0 ? 0 : Math.exp((bucket - 0.5) * RATIO));

/** Response times of a set of requests. */
export class Histogram {
  private readonly buckets = new Map<number, number>();
  count = 0;
  sum = 0;
  min = Infinity;
  max = 0;

  add(ms: number): void {
    const value = Math.max(0, ms);
    const bucket = bucketOf(value);
    this.buckets.set(bucket, (this.buckets.get(bucket) ?? 0) + 1);
    this.count += 1;
    this.sum += value;
    if (value < this.min) this.min = value;
    if (value > this.max) this.max = value;
  }

  /** The time under which `percent` % of the requests finished (0 without requests). */
  percentile(percent: number): number {
    if (!this.count) return 0;
    if (percent >= 100) return this.max;
    const rank = Math.max(1, Math.ceil((percent / 100) * this.count));
    let seen = 0;
    for (const bucket of [...this.buckets.keys()].sort((a, b) => a - b)) {
      seen += this.buckets.get(bucket)!;
      // Clamp to what was seen: a single bucket must not report beyond its values.
      if (seen >= rank) return Math.min(this.max, Math.max(this.min, bucketValue(bucket)));
    }
    return this.max;
  }

  get avg(): number {
    return this.count ? this.sum / this.count : 0;
  }
}

const round = (value: number) => Math.round(value * 10) / 10;

/** Requests of a set: how many, how many failed, and the times of those that got an answer. */
class Tally {
  requests = 0;
  failed = 0;
  readonly times = new Histogram();

  add(ms: number | null, failed: boolean): void {
    this.requests += 1;
    if (failed) this.failed += 1;
    // A step that failed before any answer (a refused connection) has no time.
    if (ms !== null) this.times.add(ms);
  }

  stats(): LoadStats {
    const times = this.times;
    return {
      count: this.requests,
      failed: this.failed,
      avg: round(times.avg),
      min: times.count ? round(times.min) : 0,
      max: round(times.max),
      p50: round(times.percentile(50)),
      p90: round(times.percentile(90)),
      p95: round(times.percentile(95)),
      p99: round(times.percentile(99)),
    };
  }
}

interface StepTotals {
  stepId: string;
  name: string;
  location: string;
  kind: 'request' | 'query';
  tally: Tally;
  checks: number;
  failedChecks: number;
  statuses: Map<string, number>;
}

/** Distinct messages kept per run. */
const MAX_ISSUES = 100;
const MAX_MESSAGE = 300;

/** Whether a request step was answered with an error status (4xx or 5xx). */
const errorStatus = (result: ScenarioStepResult) => result.kind === 'request' && result.status !== null && result.status >= 400;

export class LoadMetrics {
  /**
   * @param statusChecked steps that check the status code themselves; in the
   * others an error status counts as a failed request, as load tools count it.
   */
  constructor(statusChecked: ReadonlySet<string> = new Set()) {
    this.statusChecked = statusChecked;
  }

  private readonly statusChecked: ReadonlySet<string>;

  private readonly steps = new Map<string, StepTotals>();
  private readonly all = new Tally();
  private second = new Tally();
  private readonly issues = new Map<string, LoadIssue>();
  readonly points: LoadPoint[] = [];
  iterations = 0;
  checks = 0;
  failedChecks = 0;

  /**
   * Counts a finished request or database step and tells whether it failed
   * (null: delays and skipped steps are not counted).
   */
  record(result: ScenarioStepResult): boolean | null {
    if (result.kind === 'delay' || typeof result.skipped === 'string') return null;
    let step = this.steps.get(result.stepId);
    if (!step) {
      step = {
        stepId: result.stepId,
        name: result.name || '(deleted request)',
        location: result.location,
        kind: result.kind,
        tally: new Tally(),
        checks: 0,
        failedChecks: 0,
        statuses: new Map(),
      };
      this.steps.set(result.stepId, step);
    }
    const failed = failedResult(result) || (errorStatus(result) && !this.statusChecked.has(result.stepId));
    for (const tally of [step.tally, this.all, this.second]) tally.add(result.totalMs, failed);
    const failedChecks = result.tests.filter((test) => !test.passed);
    step.checks += result.tests.length;
    step.failedChecks += failedChecks.length;
    this.checks += result.tests.length;
    this.failedChecks += failedChecks.length;
    if (result.kind === 'request') {
      const status = result.status === null ? 'error' : String(result.status);
      step.statuses.set(status, (step.statuses.get(status) ?? 0) + 1);
    }
    if (result.error) this.issue(step.name, result.error);
    for (const test of failedChecks) this.issue(step.name, `${test.label} — ${test.message ?? `got ${test.actual ?? 'nothing'}`}`);
    return failed;
  }

  private issue(stepName: string, message: string): void {
    const text = message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}…` : message;
    const key = `${stepName}\n${text}`;
    const known = this.issues.get(key);
    if (known) known.count += 1;
    else if (this.issues.size < MAX_ISSUES) this.issues.set(key, { stepName, message: text, count: 1 });
  }

  /** Requests of the second not closed yet. */
  get pendingRequests(): number {
    return this.second.requests;
  }

  /** Closes the current second. */
  tick(second: number, users: number): LoadPoint {
    const current = this.second.stats();
    const point: LoadPoint = {
      second,
      users,
      requests: current.count,
      failed: current.failed,
      avg: current.avg,
      p50: current.p50,
      p95: current.p95,
      p99: current.p99,
    };
    this.points.push(point);
    this.second = new Tally();
    return point;
  }

  /** All requests and database steps so far. */
  totals(): LoadStats {
    return this.all.stats();
  }

  stepStats(): LoadStepStats[] {
    return [...this.steps.values()].map((step) => ({
      ...step.tally.stats(),
      stepId: step.stepId,
      name: step.name,
      location: step.location,
      kind: step.kind,
      checks: step.checks,
      failedChecks: step.failedChecks,
      statuses: Object.fromEntries(step.statuses),
    }));
  }

  issueList(): LoadIssue[] {
    return [...this.issues.values()].sort((a, b) => b.count - a.count);
  }

  /** A threshold's value so far (null while nothing it measures has run). */
  value(threshold: LoadThreshold, elapsedSeconds: number): number | null {
    const step = threshold.stepId ? this.steps.get(threshold.stepId) : undefined;
    if (threshold.stepId && !step) return null;
    const tally = step ? step.tally : this.all;
    const checks = step ? step.checks : this.checks;
    const failedChecks = step ? step.failedChecks : this.failedChecks;
    switch (threshold.metric) {
      case 'errorRate':
        return tally.requests ? round((tally.failed / tally.requests) * 100) : null;
      case 'failedChecks':
        return checks ? round((failedChecks / checks) * 100) : null;
      case 'rps':
        return elapsedSeconds > 0 ? round(tally.requests / elapsedSeconds) : null;
      default:
        return tally.times.count ? tally.stats()[threshold.metric] : null;
    }
  }

  /** Checks the enabled thresholds against the run so far. */
  evaluate(thresholds: LoadThreshold[], elapsedSeconds: number): LoadThresholdResult[] {
    const name = (stepId: string) => this.steps.get(stepId)?.name ?? null;
    return thresholds
      .filter((threshold) => threshold.enabled)
      .map((threshold) => {
        const actual = this.value(threshold, elapsedSeconds);
        const passed = actual === null || (threshold.operator === 'below' ? actual < threshold.value : actual > threshold.value);
        return { id: threshold.id, label: describeThreshold(threshold, name), actual, passed };
      });
  }
}
