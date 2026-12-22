import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { LoadPlanConfig, LoadRunDetail, LoadRunStatus, LoadRunSummary, StartLoadRunPayload } from '@tiger-developer-platform/contracts';
import type { LoadRunner, LoadRunResult } from '@tiger-developer-platform/http-engine/load-runner';

import { ConnectionsService } from '../database/connections/connections.service';
import { ConnectionQueryService } from '../database/drivers/connection-query.service';
import { RunningQueriesService } from '../database/drivers/running-queries.service';
import { HttpClientService } from '../http/http-client.service';
import { LoadPlansService, runSummary } from './load-plans.service';

/** Rows a database step of a load test reads at most. */
const QUERY_MAX_ROWS = 1000;

interface ActiveRun {
  id: string;
  planId: string;
  startedAt: string;
  started: number;
  config: LoadPlanConfig;
  scenarioName: string;
  environmentName: string | null;
  runner: LoadRunner;
}

/** The engine is an ES module; the service is CommonJS, so it is loaded on first use. */
const engine = () =>
  Promise.all([
    import('@tiger-developer-platform/http-engine/load'),
    import('@tiger-developer-platform/http-engine/load-bundle'),
    import('@tiger-developer-platform/http-engine/load-runner'),
    import('@tiger-developer-platform/http-engine/load-samples'),
    import('@tiger-developer-platform/http-engine/scenario'),
  ]).then(([load, bundle, runner, samples, scenario]) => ({ ...load, ...bundle, ...runner, ...samples, ...scenario }));

/**
 * Load runs: one at a time, in this process, with the HTTP client's agents
 * (certificates, proxy, OAuth tokens) and the saved database connections.
 * Finished runs are saved with their plan.
 */
@Injectable()
export class LoadRunsService implements OnModuleDestroy {
  private readonly logger = new Logger(LoadRunsService.name);
  private readonly active = new Map<string, ActiveRun>();

  constructor(
    private readonly plans: LoadPlansService,
    private readonly client: HttpClientService,
    private readonly queries: ConnectionQueryService,
    private readonly runningQueries: RunningQueriesService,
    private readonly connections: ConnectionsService,
  ) {}

  onModuleDestroy(): void {
    for (const run of this.active.values()) run.runner.stop();
  }

  /** Whether a plan has a run going on. */
  isRunning(planId: string): boolean {
    return [...this.active.values()].some((run) => run.planId === planId);
  }

  activeRuns(): LoadRunSummary[] {
    return [...this.active.values()].map((run) => runSummary(this.detail(run, 'running', null, null)));
  }

  async start(payload: StartLoadRunPayload): Promise<LoadRunDetail> {
    this.plans.get(payload.planId);
    if (this.active.size) throw new ConflictException('A load test is already running. Stop it before starting another.');
    const { createLoadConfig, readLoadBundle, loadBundleProblem, bundleDependencies, bundleSecrets, LoadRunner, createDefinition } = await engine();
    const config = createLoadConfig(payload.config);
    const bundle = readLoadBundle(payload.bundle);
    const definition = createDefinition(bundle.definition);
    if (!definition.steps.some((step) => step.enabled && step.kind !== 'delay')) throw new BadRequestException('The scenario has no requests or queries to run.');
    const problem = loadBundleProblem(bundle);
    if (problem) throw new BadRequestException(problem);

    const dependencies = bundleDependencies(bundle, payload.environmentName ?? null, {
      send: (request, signal) => this.client.send(request, signal),
      connection: (connectionId) => {
        try {
          const profile = this.connections.findOne(connectionId);
          return { name: profile.name, type: profile.type };
        } catch {
          return null;
        }
      },
      query: async (connectionId, sql, signal) => {
        const queryId = randomUUID();
        const cancel = () => void this.runningQueries.cancel(queryId).catch(() => undefined);
        signal.addEventListener('abort', cancel, { once: true });
        try {
          return await this.queries.executeQuery(connectionId, { sql, maxRows: QUERY_MAX_ROWS, queryId, skipHistory: true });
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      },
    });

    if (this.active.size) throw new ConflictException('A load test is already running. Stop it before starting another.');
    const run: ActiveRun = {
      id: randomUUID(),
      planId: payload.planId,
      startedAt: new Date().toISOString(),
      started: Date.now(),
      config,
      scenarioName: payload.scenarioName,
      environmentName: payload.environmentName ?? null,
      runner: new LoadRunner({ config, definition, dependencies, secrets: bundleSecrets(bundle) }),
    };
    this.active.set(run.id, run);
    this.logger.log(`Load test started: ${run.scenarioName} (${run.id})`);
    void run.runner.run().then(
      (result) => this.finish(run, result, null),
      (error: unknown) => this.finish(run, null, error instanceof Error ? error.message : String(error)),
    );
    return this.detail(run, 'running', null, null);
  }

  stop(id: string): void {
    const run = this.active.get(id);
    if (!run) throw new NotFoundException('The run has already ended.');
    run.runner.stop();
  }

  /** A run going on, or a saved one; `after` leaves out the seconds already shown. */
  get(id: string, after = 0): LoadRunDetail {
    const active = this.active.get(id);
    const detail = active ? this.detail(active, 'running', null, null) : this.plans.run(id);
    return after > 0 ? { ...detail, points: detail.points.filter((point) => point.second > after) } : detail;
  }

  private finish(run: ActiveRun, result: LoadRunResult | null, error: string | null): void {
    const status: LoadRunStatus = error
      ? 'error'
      : result!.outcome === 'aborted'
        ? 'aborted'
        : result!.outcome === 'stopped'
          ? 'stopped'
          : result!.thresholds.some((threshold) => !threshold.passed)
            ? 'failed'
            : 'passed';
    const detail = this.detail(run, status, result, error);
    try {
      this.plans.saveRun(detail, run.runner.samples.kept);
    } catch (failure) {
      this.logger.error(`The load test run could not be saved: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
    this.active.delete(run.id);
    this.logger.log(`Load test ended: ${run.scenarioName} (${status})`);
  }

  private detail(run: ActiveRun, status: LoadRunStatus, result: LoadRunResult | null, error: string | null): LoadRunDetail {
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
}
