import type { LoadPlanConfig, LoadPoint, LoadRunDetail, LoadRunStatus, LoadThresholdResult } from '@tiger-developer-platform/contracts';

import { profileSeconds, usersAt } from './load.ts';
import { LoadMetrics } from './load-metrics.ts';
import { LoadSamples } from './load-samples.ts';
import { runScenario, type ScenarioDefinition, type ScenarioDependencies } from './scenario.ts';

/*
 * Runs a scenario with virtual users: each user runs it again and again
 * (one iteration at a time, with fresh run values and the next data row)
 * while the profile wants it. Users above the profile's count finish their
 * iteration, then stop; at the end they get a grace period, then what is
 * still running is cancelled (and not counted).
 */

export type LoadOutcome = 'completed' | 'stopped' | 'aborted';

export interface LoadRunOptions {
  config: LoadPlanConfig;
  definition: ScenarioDefinition;
  dependencies: Omit<ScenarioDependencies, 'onResult' | 'stepDelayMs' | 'keepRequests'>;
  /** Values masked in the requests kept. */
  secrets?: string[];
  /** Called with each second as it closes. */
  onPoint?: (point: LoadPoint) => void;
  /** How long users may take to finish their iteration at the end (ms). */
  gracefulStopMs?: number;
  /** Length of a second of the profile, in ms (shorter in tests). */
  secondMs?: number;
  random?: () => number;
}

export interface LoadRunResult {
  outcome: LoadOutcome;
  durationMs: number;
  thresholds: LoadThresholdResult[];
  /** The threshold that stopped the run (outcome 'aborted'). */
  abortedBy: string | null;
}

interface User {
  stopping: boolean;
  done: Promise<void>;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

/** How often the users are matched to the profile (ms). */
const SCHEDULE_MS = 100;

/** Request steps that check the status code (with their own checks or the request's). */
function statusCheckedSteps(definition: ScenarioDefinition, dependencies: LoadRunOptions['dependencies']): Set<string> {
  const checked = new Set<string>();
  for (const step of definition.steps) {
    if (step.kind !== 'request') continue;
    const request = step.requestChecks ? dependencies.resolve(step.nodeId)?.request : undefined;
    const tests = [...step.tests, ...(request?.tests ?? [])];
    if (tests.some((test) => test.enabled && test.source === 'status')) checked.add(step.id);
  }
  return checked;
}

export class LoadRunner {
  readonly metrics: LoadMetrics;
  readonly samples: LoadSamples;
  private readonly users: User[] = [];
  private readonly cancel = new AbortController();
  private stopRequested = false;
  private startedAt = 0;
  private rowCursor = 0;
  private startedUsers = 0;
  peakUsers = 0;
  private readonly options: LoadRunOptions;

  constructor(options: LoadRunOptions) {
    this.options = options;
    this.metrics = new LoadMetrics(statusCheckedSteps(options.definition, options.dependencies));
    this.samples = new LoadSamples(options.secrets);
  }

  /** Users running now (those finishing their last iteration included). */
  get activeUsers(): number {
    return this.users.length;
  }

  /** Seconds since the start, in profile seconds. */
  get elapsedSeconds(): number {
    return this.startedAt ? (Date.now() - this.startedAt) / (this.options.secondMs ?? 1000) : 0;
  }

  /** Ends the run early: users finish their iteration within the grace period. */
  stop(): void {
    this.stopRequested = true;
  }

  private thinkMs(): number {
    const { minMs, maxMs } = this.options.config.thinkTime;
    return minMs + Math.round((this.options.random ?? Math.random)() * (maxMs - minMs));
  }

  private startUser(): void {
    const { definition, dependencies } = this.options;
    const rows = definition.data?.rows ?? [];
    const user: User = { stopping: false, done: Promise.resolve() };
    const signal = this.cancel.signal;
    const number = ++this.startedUsers;
    let iterations = 0;
    user.done = (async () => {
      while (!user.stopping && !signal.aborted) {
        const row = rows.length ? rows[this.rowCursor++ % rows.length] : null;
        const iteration: ScenarioDefinition = { ...definition, iterations: 1, data: row && definition.data ? { ...definition.data, rows: [row] } : null };
        const started = Date.now();
        iterations += 1;
        const current = iterations;
        try {
          await runScenario(iteration, signal, {
            ...dependencies,
            onResult: (result) => {
              if (signal.aborted) return;
              const failed = this.metrics.record(result);
              if (failed !== null) this.samples.add(result, { user: number, iteration: current, failed });
            },
            keepRequests: true,
            stepDelayMs: () => this.thinkMs(),
          });
          if (!signal.aborted) this.metrics.iterations += 1;
        } catch (error) {
          // The engine reports step errors in results; this is a failure of the run itself.
          if (!signal.aborted) throw error;
        }
        if (user.stopping || signal.aborted) break;
        // An iteration that sent nothing must not spin the process.
        await sleep(Math.max(this.thinkMs(), Date.now() - started < 5 ? 50 : 0), signal);
      }
    })().finally(() => {
      this.users.splice(this.users.indexOf(user), 1);
    });
    this.users.push(user);
    this.peakUsers = Math.max(this.peakUsers, this.users.length);
  }

  /** Starts or winds down users to match the profile. */
  private schedule(target: number): void {
    const running = this.users.filter((user) => !user.stopping);
    if (running.length > target) {
      for (const user of running.slice(target)) user.stopping = true;
      return;
    }
    let missing = target - running.length;
    // Users winding down are kept on before new ones start.
    for (const user of this.users) {
      if (!missing) break;
      if (user.stopping) {
        user.stopping = false;
        missing -= 1;
      }
    }
    for (; missing > 0; missing -= 1) this.startUser();
  }

  async run(): Promise<LoadRunResult> {
    const { config, onPoint } = this.options;
    const secondMs = this.options.secondMs ?? 1000;
    const total = profileSeconds(config.profile);
    const abortOn = config.thresholds.filter((threshold) => threshold.enabled && threshold.abort);
    this.startedAt = Date.now();
    let closed = 0;
    let abortedBy: string | null = null;
    let failure: unknown = null;
    const failed = (error: unknown) => {
      failure ??= error;
      this.stopRequested = true;
    };

    while (true) {
      const elapsed = this.elapsedSeconds;
      while (closed + 1 <= Math.min(elapsed, total)) {
        closed += 1;
        const point = this.metrics.tick(closed, this.activeUsers);
        onPoint?.(point);
        const broken = this.metrics.evaluate(abortOn, closed).find((result) => !result.passed);
        if (broken && !abortedBy) {
          abortedBy = broken.label;
          this.stopRequested = true;
        }
      }
      if (this.stopRequested || elapsed >= total) break;
      const before = this.users.length;
      this.schedule(usersAt(config.profile, elapsed));
      for (const user of this.users.slice(before)) user.done.catch(failed);
      await sleep(Math.min(SCHEDULE_MS, secondMs / 10));
    }

    for (const user of this.users) user.stopping = true;
    const finished = Promise.allSettled(this.users.map((user) => user.done));
    const grace = new AbortController();
    await Promise.race([finished, sleep(this.options.gracefulStopMs ?? 10_000, grace.signal)]);
    grace.abort();
    this.cancel.abort();
    await finished;
    // Requests that finished after the last full second get a point of their own.
    if (this.metrics.pendingRequests > 0) {
      const point = this.metrics.tick(closed + 1, 0);
      onPoint?.(point);
    }
    if (failure) throw failure;

    const durationMs = Date.now() - this.startedAt;
    return {
      outcome: abortedBy ? 'aborted' : this.stopRequested ? 'stopped' : 'completed',
      durationMs,
      thresholds: this.metrics.evaluate(config.thresholds, Math.max(durationMs / secondMs, 1e-9)),
      abortedBy,
    };
  }
}

/** What identifies a run in its details. */
export interface LoadRunInfo {
  id: string;
  planId: string;
  startedAt: string;
  /** When it started (ms), for the duration while it runs. */
  started: number;
  config: LoadPlanConfig;
  scenarioName: string;
  environmentName: string | null;
  runner: LoadRunner;
}

/** How a finished run is called: failed when it missed a threshold. */
export const loadRunStatus = (result: LoadRunResult): LoadRunStatus =>
  result.outcome !== 'completed' ? result.outcome : result.thresholds.some((threshold) => !threshold.passed) ? 'failed' : 'passed';

/** A run as shown and saved, with its numbers so far. */
export function loadRunDetail(run: LoadRunInfo, status: LoadRunStatus, result: LoadRunResult | null, error: string | null): LoadRunDetail {
  const { metrics } = run.runner;
  const durationMs = result?.durationMs ?? Date.now() - run.started;
  const seconds = Math.max(durationMs / 1000, 0.001);
  const totals = metrics.totals();
  return {
    id: run.id,
    planId: run.planId,
    status,
    startedAt: run.startedAt,
    durationMs,
    scenarioName: run.scenarioName,
    environmentName: run.environmentName,
    peakUsers: run.runner.peakUsers,
    iterations: metrics.iterations,
    checks: metrics.checks,
    failedChecks: metrics.failedChecks,
    rps: Math.round((totals.count / seconds) * 10) / 10,
    totals,
    thresholds: result?.thresholds ?? metrics.evaluate(run.config.thresholds, seconds),
    error,
    config: run.config,
    steps: metrics.stepStats(),
    points: [...metrics.points],
    issues: metrics.issueList(),
  };
}
