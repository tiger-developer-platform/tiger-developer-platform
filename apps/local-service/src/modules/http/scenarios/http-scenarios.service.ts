import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type {
  HttpScenario,
  HttpScenarioRun,
  HttpScenarioRunSummary,
  SaveHttpScenarioPayload,
  SaveHttpScenarioRunPayload,
} from '@tiger-developer-platform/contracts';

import { StorageService } from '../../../core/storage/storage.service';

interface ScenarioRow {
  id: string;
  name: string;
  definition_json: string;
  position: number;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  scenario_id: string;
  started_at: string;
  summary_json: string;
  results_json: string;
}

/** Saved runs kept per scenario; older ones are removed. */
export const KEPT_RUNS = 20;

const parse = <T>(json: string, fallback: T): T => {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
};

/** API test scenarios of the HTTP client and their latest runs. */
@Injectable()
export class HttpScenariosService {
  constructor(private readonly storage: StorageService) {}

  private get db() {
    return this.storage.getDatabase();
  }

  private row(id: string): ScenarioRow {
    const row = this.db.prepare('SELECT * FROM http_scenarios WHERE id = ?').get(id) as ScenarioRow | undefined;
    if (!row) throw new NotFoundException('Scenario not found.');
    return row;
  }

  private summary(row: RunRow): HttpScenarioRunSummary {
    const stored = parse<Partial<HttpScenarioRunSummary>>(row.summary_json, {});
    return {
      id: row.id,
      startedAt: row.started_at,
      totalMs: stored.totalMs ?? 0,
      steps: stored.steps ?? 0,
      failedSteps: stored.failedSteps ?? 0,
      checks: stored.checks ?? 0,
      failedChecks: stored.failedChecks ?? 0,
      stopped: stored.stopped ?? false,
      environmentName: stored.environmentName ?? null,
    };
  }

  private lastRun(scenarioId: string): HttpScenarioRunSummary | null {
    const row = this.db
      .prepare('SELECT * FROM http_scenario_runs WHERE scenario_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1')
      .get(scenarioId) as RunRow | undefined;
    return row ? this.summary(row) : null;
  }

  private toScenario(row: ScenarioRow): HttpScenario {
    return {
      id: row.id,
      name: row.name,
      definition: parse<Record<string, unknown>>(row.definition_json, {}),
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastRun: this.lastRun(row.id),
    };
  }

  list(): HttpScenario[] {
    const rows = this.db.prepare('SELECT * FROM http_scenarios ORDER BY position, created_at').all() as ScenarioRow[];
    return rows.map((row) => this.toScenario(row));
  }

  get(id: string): HttpScenario {
    return this.toScenario(this.row(id));
  }

  create(payload: SaveHttpScenarioPayload): HttpScenario {
    const id = randomUUID();
    const { next } = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM http_scenarios').get() as { next: number };
    this.db
      .prepare('INSERT INTO http_scenarios (id, name, definition_json, position) VALUES (?, ?, ?, ?)')
      .run(id, payload.name.trim(), JSON.stringify(payload.definition), next);
    return this.get(id);
  }

  update(id: string, payload: SaveHttpScenarioPayload): HttpScenario {
    this.row(id);
    this.db
      .prepare('UPDATE http_scenarios SET name = ?, definition_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(payload.name.trim(), JSON.stringify(payload.definition), id);
    return this.get(id);
  }

  delete(id: string): void {
    this.row(id);
    this.db.prepare('DELETE FROM http_scenarios WHERE id = ?').run(id);
  }

  /** Saved runs, newest first, without their step results. */
  runs(scenarioId: string): HttpScenarioRunSummary[] {
    this.row(scenarioId);
    const rows = this.db
      .prepare('SELECT * FROM http_scenario_runs WHERE scenario_id = ? ORDER BY started_at DESC, rowid DESC')
      .all(scenarioId) as RunRow[];
    return rows.map((row) => this.summary(row));
  }

  run(scenarioId: string, runId: string): HttpScenarioRun {
    const row = this.db.prepare('SELECT * FROM http_scenario_runs WHERE id = ? AND scenario_id = ?').get(runId, scenarioId) as
      | RunRow
      | undefined;
    if (!row) throw new NotFoundException('Run not found.');
    return { ...this.summary(row), scenarioId, results: parse<Array<Record<string, unknown>>>(row.results_json, []) };
  }

  /** Saves a finished run and keeps only the latest KEPT_RUNS. */
  addRun(scenarioId: string, payload: SaveHttpScenarioRunPayload): HttpScenarioRunSummary {
    this.row(scenarioId);
    const id = randomUUID();
    const { results, startedAt, ...totals } = payload;
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO http_scenario_runs (id, scenario_id, started_at, summary_json, results_json) VALUES (?, ?, ?, ?, ?)')
        .run(id, scenarioId, startedAt, JSON.stringify(totals), JSON.stringify(results));
      this.db
        .prepare(
          `DELETE FROM http_scenario_runs WHERE scenario_id = ? AND id NOT IN (
             SELECT id FROM http_scenario_runs WHERE scenario_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?
           )`,
        )
        .run(scenarioId, scenarioId, KEPT_RUNS);
    })();
    return this.summary(this.db.prepare('SELECT * FROM http_scenario_runs WHERE id = ?').get(id) as RunRow);
  }

  clearRuns(scenarioId: string): void {
    this.row(scenarioId);
    this.db.prepare('DELETE FROM http_scenario_runs WHERE scenario_id = ?').run(scenarioId);
  }
}
