import type { LoadPlanConfig, LoadRunDetail } from '@tiger-developer-platform/contracts';
import { peakUsers, profileSeconds } from '@tiger-developer-platform/http-engine/load';
import { failedRate } from '@tiger-developer-platform/http-engine/load-report';
import { useEffect } from 'react';

import { AlertTriangle, ExternalLink, ListChecks } from '../../../core/icons';
import { openItem } from '../../../core/lib/openItem';
import { formatMs, formatSeconds } from '../lib/format';
import { describeSteps, type PlanStep } from '../lib/planSteps';
import type { LoadCatalog } from '../useLoadCatalog';
import StepBadge from './StepBadge';

interface PlanOverviewProps {
  scenarioId: string | null;
  config: LoadPlanConfig;
  /** The run shown in the results: its figures are added to the steps. */
  run: LoadRunDetail | null;
  catalog: LoadCatalog;
}

const plural = (count: number, one: string) => `${count.toLocaleString()} ${count === 1 ? one : `${one}s`}`;

function Names({ label, names, className }: { label: string; names: string[]; className: string }) {
  if (!names.length) return null;
  return (
    <span className={className}>
      {label} <span className="font-mono">{names.map((name) => `{{${name}}}`).join(', ')}</span>
    </span>
  );
}

function StepRow({ item, run }: { item: PlanStep; run: LoadRunDetail | null }) {
  const { step, request } = item;
  const stats = run?.steps.find((entry) => entry.stepId === step.id);
  const nodeId = step.kind === 'request' && request ? step.nodeId : null;
  const content = (
    <>
      <span className="w-5 shrink-0 pt-px text-right text-[11px] text-(--c-626b7a)">{item.number}</span>
      <span className="flex w-9 shrink-0 pt-0.5">
        <StepBadge step={step} request={request} />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium text-(--c-e5e7eb)">{item.name}</span>
          {item.location && <span className="truncate text-[10.5px] text-(--c-626b7a)">{item.location}</span>}
        </span>
        {item.target && <span className="line-clamp-2 break-all font-mono text-[11px] text-(--c-9ca3af)">{item.target}</span>}
        <span className="flex flex-wrap gap-x-3 text-[11px] text-(--c-737d8d) empty:hidden">
          <Names label="uses" names={item.uses} className="" />
          <Names label="saves" names={item.saves} className="text-blue-300" />
          {item.checks > 0 && <span>{plural(item.checks, 'check')}</span>}
          {item.facts.map((fact) => (
            <span key={fact}>{fact}</span>
          ))}
        </span>
        {step.enabled && <Names label="Not defined, sent as written:" names={item.missing} className="text-[11px] text-amber-300" />}
        {step.enabled && item.problem && <span className="text-[11px] text-red-300">{item.problem}</span>}
      </span>
      {stats && (
        <span className="shrink-0 text-right text-[11px] text-(--c-9ca3af)" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <span className="block">p95 {formatMs(stats.p95)}</span>
          <span className={`block text-[10.5px] ${stats.failed ? 'text-red-300' : 'text-(--c-626b7a)'}`}>
            {failedRate(stats).toFixed(1)}% of {stats.count.toLocaleString()} failed
          </span>
        </span>
      )}
      <span className="w-4 shrink-0 pt-0.5">{nodeId && <ExternalLink size={13} className="text-(--c-626b7a) group-hover:text-blue-400" />}</span>
    </>
  );
  const rowClass = `flex w-full items-start gap-2.5 px-3 py-2 text-left text-xs ${step.enabled ? '' : 'opacity-50'}`;
  return (
    <li className="border-t border-(--c-1c2029) first:border-t-0">
      {nodeId ? (
        <button type="button" title="Open the request in the HTTP client" onClick={() => openItem('http:request', nodeId)} className={`group ${rowClass} hover:bg-(--c-171b24)`}>
          {content}
        </button>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
    </li>
  );
}

/** What the load test runs: how its users go through the scenario, and each step with the address it sends to. */
export default function PlanOverview({ scenarioId, config, run, catalog }: PlanOverviewProps) {
  const { reload } = catalog;
  // Another window may have changed the scenario or its requests.
  useEffect(() => {
    void reload();
  }, [reload]);

  const noteClass = 'p-6 text-center text-xs text-(--c-626b7a)';
  const definition = catalog.definitionOf(scenarioId);
  if (!scenarioId) return <p className={noteClass}>Choose a scenario above to see what the load test runs.</p>;
  if (!catalog.scenarios) return <p className={noteClass}>{catalog.error ?? 'Loading…'}</p>;
  if (!definition) return <p className={noteClass}>The scenario was deleted. Choose another one above.</p>;

  const environment = catalog.environments.find((item) => item.id === config.environment);
  const steps = describeSteps(definition, catalog.tree, environment);
  const sending = steps.filter(({ step }) => step.enabled && step.kind !== 'delay');
  const faulty = sending.filter((item) => item.missing.length || item.problem).length;
  const users = peakUsers(config.profile);
  const { minMs, maxMs } = config.thinkTime;

  return (
    <div className="h-full overflow-auto p-4">
      <div className="grid max-w-[1000px] gap-3">
        <div className="flex items-start gap-3 text-xs">
          <p className="min-w-0 flex-1 leading-relaxed text-(--c-9ca3af)">
            {config.profile.kind === 'ramping' ? 'Up to ' : ''}
            <strong className="text-(--c-e5e7eb)">{plural(users, 'virtual user')}</strong> {users === 1 ? 'goes' : 'go'} through these steps in order, again and again, for{' '}
            <strong className="text-(--c-e5e7eb)">{formatSeconds(profileSeconds(config.profile))}</strong>
            {maxMs ? `, waiting ${minMs === maxMs ? maxMs : `${minMs} to ${maxMs}`} ms between requests` : ', without waiting between requests'}.{' '}
            {environment ? (
              <>
                Values come from the environment <strong className="text-emerald-300">{environment.name}</strong> first, then the collection.
              </>
            ) : (
              'No environment is chosen: values come from the collection.'
            )}
            {definition.data && ` Each time through takes the next of the ${plural(definition.data.rows.length, 'row')} of ${definition.data.fileName}.`}
          </p>
          <button
            type="button"
            onClick={() => openItem('http:scenario', scenarioId)}
            title="Open the scenario in the HTTP client, to change the steps or run it once"
            className="flex shrink-0 items-center gap-1.5 rounded border border-(--c-343a46) px-2 py-1 text-(--c-d5d8df) hover:bg-(--c-252a34)"
          >
            <ListChecks size={13} className="text-violet-300" />
            Open scenario
          </button>
        </div>
        {faulty > 0 && (
          <p className="flex items-center gap-2 text-xs text-amber-300">
            <AlertTriangle size={13} className="shrink-0" />
            {plural(faulty, 'step')} below {faulty === 1 ? 'needs' : 'need'} a look before the run.
          </p>
        )}
        {steps.length ? (
          <ol aria-label="Steps of the load test" className="rounded border border-(--c-252a33) bg-(--c-14171d)">
            {steps.map((item) => (
              <StepRow key={item.step.id} item={item} run={run} />
            ))}
          </ol>
        ) : (
          <p className={noteClass}>The scenario has no steps yet. Open it to add requests.</p>
        )}
      </div>
    </div>
  );
}
