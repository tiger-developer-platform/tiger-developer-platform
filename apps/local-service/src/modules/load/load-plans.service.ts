import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { LoadPlan, LoadRunDetail, LoadRunSummary, SaveLoadPlanPayload } from '@tiger-developer-platform/contracts';

import { StorageService } from '../../core/storage/storage.service';

interface PlanRow {
  id: string;
  name: string;
  scenario_id: string | null;
  config_json: string;
  position: number;
  created_at: string;
  updated_at: string;
}

interface RunRow {
  id: string;
  plan_id: string;
  started_at: string;
  summary_json: string;
  detail_json: string;
}

/** Saved runs kept per plan; older ones are removed. */
export const KEPT_RUNS = 30;

const parse = <T>(json: string, fallback: T): T => {
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
};

/** The parts of a run listed without its timeline and steps. */
export function runSummary(detail: LoadRunDetail): LoadRunSummary {
  const { config: _config, steps: _steps, points: _points, issues: _issues, ...summary } = detail;
  return summary;
}

/** Saved load test plans and their finished runs. */
@Injectable()
export class LoadPlansService {
  constructor(private readonly storage: StorageService) {}

  private get db() {
    return this.storage.getDatabase();
  }

  private row(id: string): PlanRow {
    const row = this.db.prepare('SELECT * FROM load_plans WHERE id = ?').get(id) as PlanRow | undefined;
    if (!row) throw new NotFoundException('Load test not found.');
    return row;
  }

  private summary(row: RunRow): LoadRunSummary {
    return { ...parse<LoadRunSummary>(row.summary_json, {} as LoadRunSummary), id: row.id, planId: row.plan_id, startedAt: row.started_at };
  }

  private lastRun(planId: string): LoadRunSummary | null {
    const row = this.db.prepare('SELECT * FROM load_runs WHERE plan_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1').get(planId) as RunRow | undefined;
    return row ? this.summary(row) : null;
  }

  private toPlan(row: PlanRow): LoadPlan {
    return {
      id: row.id,
      name: row.name,
      scenarioId: row.scenario_id,
      config: parse<Record<string, unknown>>(row.config_json, {}),
      position: row.position,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastRun: this.lastRun(row.id),
    };
  }

  list(): LoadPlan[] {
    const rows = this.db.prepare('SELECT * FROM load_plans ORDER BY position, created_at').all() as PlanRow[];
    return rows.map((row) => this.toPlan(row));
  }

  get(id: string): LoadPlan {
    return this.toPlan(this.row(id));
  }

  create(payload: SaveLoadPlanPayload): LoadPlan {
    const id = randomUUID();
    const { next } = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM load_plans').get() as { next: number };
    this.db
      .prepare('INSERT INTO load_plans (id, name, scenario_id, config_json, position) VALUES (?, ?, ?, ?, ?)')
      .run(id, payload.name.trim(), payload.scenarioId, JSON.stringify(payload.config), next);
    return this.get(id);
  }

  update(id: string, payload: SaveLoadPlanPayload): LoadPlan {
    this.row(id);
    this.db
      .prepare('UPDATE load_plans SET name = ?, scenario_id = ?, config_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(payload.name.trim(), payload.scenarioId, JSON.stringify(payload.config), id);
    return this.get(id);
  }

  delete(id: string): void {
    this.row(id);
    this.db.prepare('DELETE FROM load_plans WHERE id = ?').run(id);
  }

  /** Saved runs, newest first, without their timeline and steps. */
  runs(planId: string): LoadRunSummary[] {
    this.row(planId);
    const rows = this.db.prepare('SELECT * FROM load_runs WHERE plan_id = ? ORDER BY started_at DESC, rowid DESC').all(planId) as RunRow[];
    return rows.map((row) => this.summary(row));
  }

  run(runId: string): LoadRunDetail {
    const row = this.db.prepare('SELECT * FROM load_runs WHERE id = ?').get(runId) as RunRow | undefined;
    if (!row) throw new NotFoundException('Run not found.');
    return { ...parse<LoadRunDetail>(row.detail_json, {} as LoadRunDetail), ...this.summary(row) };
  }

  /** Saves a finished run (unless its plan was deleted meanwhile) and keeps only the latest KEPT_RUNS. */
  saveRun(detail: LoadRunDetail): void {
    const plan = this.db.prepare('SELECT id FROM load_plans WHERE id = ?').get(detail.planId);
    if (!plan) return;
    this.db.transaction(() => {
      this.db
        .prepare('INSERT INTO load_runs (id, plan_id, started_at, summary_json, detail_json) VALUES (?, ?, ?, ?, ?)')
        .run(detail.id, detail.planId, detail.startedAt, JSON.stringify(runSummary(detail)), JSON.stringify(detail));
      this.db
        .prepare(
          `DELETE FROM load_runs WHERE plan_id = ? AND id NOT IN (
             SELECT id FROM load_runs WHERE plan_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?
           )`,
        )
        .run(detail.planId, detail.planId, KEPT_RUNS);
    })();
  }

  deleteRun(planId: string, runId: string): void {
    const result = this.db.prepare('DELETE FROM load_runs WHERE id = ? AND plan_id = ?').run(runId, planId);
    if (!result.changes) throw new NotFoundException('Run not found.');
  }
}
