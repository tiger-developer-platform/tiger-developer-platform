import type { LoadMetric, LoadPlanConfig, LoadProfile, LoadThreshold } from '@tiger-developer-platform/contracts';
import {
  createStage,
  createThreshold,
  MAX_SECONDS,
  MAX_STAGES,
  MAX_THINK_MS,
  MAX_USERS,
  METRIC_LABELS,
  metricUnit,
  peakUsers,
  profileSeconds,
} from '@tiger-developer-platform/http-engine/load';
import { useMemo } from 'react';

import { NumberField, Segmented } from '../../../core/components/settingsControls';
import { labelClass } from '../../../core/components/Modal';
import { Plus, Trash2 } from '../../../core/icons';
import type { StepInfo } from '../useLoadCatalog';
import { formatSeconds } from '../lib/format';
import LoadChart from './LoadChart';

const smallInput =
  'h-7 rounded border border-(--c-303541) bg-(--c-171b24) px-1.5 text-xs text-(--c-e5e7eb) outline-none focus:border-blue-500';
const iconButton = 'shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white disabled:opacity-40';

/** The profile switched to the other kind, keeping its users and duration. */
function switchProfile(profile: LoadProfile, kind: LoadProfile['kind']): LoadProfile {
  if (profile.kind === kind) return profile;
  if (kind === 'ramping') {
    const users = peakUsers(profile);
    const seconds = profileSeconds(profile);
    const ramp = Math.max(1, Math.min(60, Math.round(seconds / 4)));
    return {
      kind: 'ramping',
      startUsers: 0,
      stages: [
        { seconds: ramp, users },
        { seconds: Math.max(1, seconds - 2 * ramp), users },
        { seconds: ramp, users: 0 },
      ],
    };
  }
  return { kind: 'constant', users: Math.max(1, peakUsers(profile)), seconds: Math.max(1, profileSeconds(profile)) };
}

/** Users over time of the profile, for the preview chart: its corners (ramps are linear). */
function profilePoints(profile: LoadProfile) {
  if (profile.kind === 'constant') return { x: [0, profile.seconds], users: [profile.users, profile.users] };
  const x = [0];
  const users = [profile.startUsers];
  for (const stage of profile.stages) {
    x.push(x[x.length - 1] + stage.seconds);
    users.push(stage.users);
  }
  return { x, users };
}

/** Load profile and think time of a plan. */
export function LoadProfileEditor({ config, onChange }: { config: LoadPlanConfig; onChange: (config: LoadPlanConfig) => void }) {
  const profile = config.profile;
  const setProfile = (next: LoadProfile) => onChange({ ...config, profile: next });
  const preview = useMemo(() => profilePoints(profile), [profile]);

  return (
    <div className="h-full overflow-auto p-4">
      <div className="grid max-w-[880px] gap-5">
        <div className="flex flex-wrap items-center gap-3">
          <Segmented
            label="Load profile"
            compact
            value={profile.kind}
            options={[
              ['constant', 'Constant users'],
              ['ramping', 'Ramping stages'],
            ]}
            onChange={(kind) => setProfile(switchProfile(profile, kind))}
          />
          <span className="text-[11px] text-(--c-737d8d)">
            Up to {peakUsers(profile)} {peakUsers(profile) === 1 ? 'user' : 'users'} for {formatSeconds(profileSeconds(profile))}
          </span>
        </div>

        {profile.kind === 'constant' ? (
          <div className="grid grid-cols-[repeat(2,max-content)] gap-6">
            <div>
              <label className={labelClass} htmlFor="load-users">
                Virtual users
              </label>
              <NumberField id="load-users" value={profile.users} min={1} max={MAX_USERS} onChange={(users) => setProfile({ ...profile, users })} />
            </div>
            <div>
              <label className={labelClass} htmlFor="load-seconds">
                Duration
              </label>
              <NumberField id="load-seconds" value={profile.seconds} min={1} max={MAX_SECONDS} suffix="seconds" onChange={(seconds) => setProfile({ ...profile, seconds })} />
            </div>
          </div>
        ) : (
          <div className="grid gap-2">
            <div className="flex items-center gap-2 text-xs text-(--c-9ca3af)">
              <label htmlFor="load-start-users">Start with</label>
              <input
                id="load-start-users"
                type="number"
                min={0}
                max={MAX_USERS}
                value={profile.startUsers}
                onChange={(event) => setProfile({ ...profile, startUsers: Math.min(MAX_USERS, Math.max(0, Math.round(Number(event.target.value) || 0))) })}
                className={`${smallInput} w-20`}
              />
              users
            </div>
            <ol className="grid gap-1.5" aria-label="Stages">
              {profile.stages.map((stage, index) => {
                const set = (patch: Partial<typeof stage>) => setProfile({ ...profile, stages: profile.stages.map((item, at) => (at === index ? { ...item, ...patch } : item)) });
                return (
                  <li key={index} className="flex items-center gap-2 text-xs text-(--c-9ca3af)">
                    <span className="w-14 text-(--c-737d8d)">Stage {index + 1}</span>
                    go to
                    <input
                      type="number"
                      aria-label={`Users of stage ${index + 1}`}
                      min={0}
                      max={MAX_USERS}
                      value={stage.users}
                      onChange={(event) => set({ users: Math.min(MAX_USERS, Math.max(0, Math.round(Number(event.target.value) || 0))) })}
                      className={`${smallInput} w-20`}
                    />
                    users over
                    <input
                      type="number"
                      aria-label={`Seconds of stage ${index + 1}`}
                      min={1}
                      max={MAX_SECONDS}
                      value={stage.seconds}
                      onChange={(event) => set({ seconds: Math.min(MAX_SECONDS, Math.max(1, Math.round(Number(event.target.value) || 1))) })}
                      className={`${smallInput} w-20`}
                    />
                    seconds
                    <button
                      type="button"
                      className={iconButton}
                      disabled={profile.stages.length === 1}
                      title="Remove the stage"
                      aria-label={`Remove stage ${index + 1}`}
                      onClick={() => setProfile({ ...profile, stages: profile.stages.filter((_, at) => at !== index) })}
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                );
              })}
            </ol>
            <button
              type="button"
              disabled={profile.stages.length >= MAX_STAGES}
              onClick={() => setProfile({ ...profile, stages: [...profile.stages, createStage({ users: profile.stages[profile.stages.length - 1]?.users ?? 10, seconds: 30 })] })}
              className="flex w-fit items-center gap-1 rounded px-1.5 py-1 text-xs text-blue-400 hover:bg-(--c-252a34) disabled:opacity-40"
            >
              <Plus size={12} />
              Add stage
            </button>
          </div>
        )}

        <LoadChart title="Virtual users" x={preview.x} series={[{ id: 'users', label: 'Users', color: 'var(--series-1)', values: preview.users }]} unit="" height={150} area />

        <div>
          <span className={labelClass}>Think time</span>
          <div className="flex items-center gap-2 text-xs text-(--c-9ca3af)">
            Each user waits
            <input
              type="number"
              aria-label="Shortest think time"
              min={0}
              max={MAX_THINK_MS}
              value={config.thinkTime.minMs}
              onChange={(event) => {
                const minMs = Math.min(MAX_THINK_MS, Math.max(0, Math.round(Number(event.target.value) || 0)));
                onChange({ ...config, thinkTime: { minMs, maxMs: Math.max(minMs, config.thinkTime.maxMs) } });
              }}
              className={`${smallInput} w-20`}
            />
            to
            <input
              type="number"
              aria-label="Longest think time"
              min={0}
              max={MAX_THINK_MS}
              value={config.thinkTime.maxMs}
              onChange={(event) => {
                const maxMs = Math.min(MAX_THINK_MS, Math.max(0, Math.round(Number(event.target.value) || 0)));
                onChange({ ...config, thinkTime: { minMs: Math.min(maxMs, config.thinkTime.minMs), maxMs } });
              }}
              className={`${smallInput} w-20`}
            />
            ms between its requests and iterations
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-(--c-626b7a)">
            Real users pause between actions; without think time each user sends as fast as the server answers. Each user runs the scenario
            again and again with fresh run values, taking the next row of its data file.
          </p>
        </div>
      </div>
    </div>
  );
}

const METRICS = Object.keys(METRIC_LABELS) as LoadMetric[];

/** What a percentile covers, next to its name in the metric list. */
const METRIC_NOTES: Partial<Record<LoadMetric, string>> = {
  p50: 'half of the requests',
  p90: '90% of requests',
  p95: '95% of requests',
  p99: '99% of requests',
};

/** Thresholds the run must meet. */
export function ThresholdsEditor({
  thresholds,
  steps,
  onChange,
}: {
  thresholds: LoadThreshold[];
  steps: StepInfo[];
  onChange: (thresholds: LoadThreshold[]) => void;
}) {
  const set = (id: string, patch: Partial<LoadThreshold>) => onChange(thresholds.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  return (
    <div className="h-full overflow-auto p-4">
      <p className="mb-3 max-w-[720px] text-[11px] leading-relaxed text-(--c-626b7a)">
        The run passes when every threshold holds at its end. A threshold that stops the run is checked every second, over the run
        so far, and ends it as soon as it fails.
      </p>
      <ul className="grid max-w-[880px] gap-1.5" aria-label="Thresholds">
        {thresholds.map((threshold) => {
          const unit = metricUnit(threshold.metric);
          return (
            <li key={threshold.id} className="flex flex-wrap items-center gap-2 text-xs text-(--c-9ca3af)">
              <input
                type="checkbox"
                checked={threshold.enabled}
                aria-label="Enabled"
                onChange={(event) => set(threshold.id, { enabled: event.target.checked })}
                className="accent-blue-500"
              />
              <select
                aria-label="Metric"
                value={threshold.metric}
                onChange={(event) => set(threshold.id, { metric: event.target.value as LoadMetric })}
                className={smallInput}
              >
                {METRICS.map((metric) => (
                  <option key={metric} value={metric}>
                    {METRIC_LABELS[metric]}
                    {METRIC_NOTES[metric] ? ` · ${METRIC_NOTES[metric]}` : ''}
                  </option>
                ))}
              </select>
              of
              <select
                aria-label="Step"
                value={threshold.stepId ?? ''}
                onChange={(event) => set(threshold.id, { stepId: event.target.value || null })}
                className={`${smallInput} max-w-[220px]`}
              >
                <option value="">all requests</option>
                {steps.map((step) => (
                  <option key={step.id} value={step.id}>
                    {step.name}
                  </option>
                ))}
                {threshold.stepId && !steps.some((step) => step.id === threshold.stepId) && <option value={threshold.stepId}>Deleted step</option>}
              </select>
              <select
                aria-label="Operator"
                value={threshold.operator}
                onChange={(event) => set(threshold.id, { operator: event.target.value === 'above' ? 'above' : 'below' })}
                className={smallInput}
              >
                <option value="below">below</option>
                <option value="above">above</option>
              </select>
              <input
                type="number"
                aria-label="Value"
                min={0}
                step="any"
                value={threshold.value}
                onChange={(event) => set(threshold.id, { value: Math.max(0, Number(event.target.value) || 0) })}
                className={`${smallInput} w-24`}
              />
              <span className="w-6">{unit === 'ms' ? 'ms' : unit}</span>
              <label className="flex items-center gap-1.5" title="End the run as soon as this threshold fails">
                <input type="checkbox" checked={threshold.abort} onChange={(event) => set(threshold.id, { abort: event.target.checked })} className="accent-blue-500" />
                Stop the run
              </label>
              <button
                type="button"
                className={iconButton}
                title="Remove the threshold"
                aria-label="Remove the threshold"
                onClick={() => onChange(thresholds.filter((item) => item.id !== threshold.id))}
              >
                <Trash2 size={13} />
              </button>
            </li>
          );
        })}
      </ul>
      {thresholds.length === 0 && <p className="text-xs text-(--c-626b7a)">No thresholds: the run is shown as completed, neither passed nor failed.</p>}
      <div className="mt-3 flex flex-wrap gap-1">
        {(
          [
            ['p95', 'p95 time', { metric: 'p95', value: 500 }],
            ['errorRate', 'Failed requests', { metric: 'errorRate', value: 1 }],
            ['rps', 'Throughput', { metric: 'rps', operator: 'above', value: 10 }],
          ] as const
        ).map(([key, label, preset]) => (
          <button
            key={key}
            type="button"
            onClick={() => onChange([...thresholds, createThreshold(preset)])}
            className="flex items-center gap-1 rounded px-1.5 py-1 text-xs text-blue-400 hover:bg-(--c-252a34)"
          >
            <Plus size={12} />
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}
