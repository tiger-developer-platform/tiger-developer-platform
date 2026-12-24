import { openItem } from '../../../core/lib/openItem';
import { describeSteps } from '../lib/planSteps';
import type { LoadCatalog } from '../useLoadCatalog';
import StepBadge from './StepBadge';

const braces = (names: string[]) => names.map((name) => `{{${name}}}`).join(', ');

/** What a load test runs, in the sidebar: the steps of its scenario, in order, with the values they pass on. */
export default function PlanSteps({ scenarioId, environmentId, catalog }: { scenarioId: string | null; environmentId: unknown; catalog: LoadCatalog }) {
  const noteClass = 'py-1.5 pl-9 pr-3 text-[11px] text-(--c-626b7a)';
  const definition = catalog.definitionOf(scenarioId);
  if (!scenarioId) return <p className={noteClass}>No scenario chosen.</p>;
  if (!catalog.scenarios) return <p className={noteClass}>Loading…</p>;
  if (!definition) return <p className={noteClass}>The scenario was deleted.</p>;
  const name = catalog.scenarios.find((scenario) => scenario.id === scenarioId)?.name;
  const steps = describeSteps(definition, catalog.tree, catalog.environments.find((item) => item.id === environmentId));

  return (
    <div className="pb-1.5">
      <button
        type="button"
        onClick={() => openItem('http:scenario', scenarioId)}
        title="Open the scenario"
        className="block w-full truncate pl-9 pr-3 pt-1 text-left text-[10.5px] text-(--c-626b7a) hover:text-white"
      >
        Scenario: {name}
      </button>
      {steps.length === 0 && <p className={noteClass}>The scenario has no steps.</p>}
      <ol aria-label={`Steps of ${name}`}>
        {steps.map(({ step, request, name: stepLabel, target, uses, saves, checks, facts, missing, problem }) => {
          const notes = [checks ? `${checks} ${checks === 1 ? 'check' : 'checks'}` : '', ...facts].filter(Boolean);
          const content = (
            <>
              <span className="flex w-7 shrink-0 justify-start pt-px">
                <StepBadge step={step} request={request} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-(--c-aab1bd)">{stepLabel}</span>
                {target && <span className="block truncate font-mono text-[10px] text-(--c-626b7a)">{target}</span>}
                {uses.length > 0 && <span className="block truncate text-[10px] text-(--c-858d9b)">uses {braces(uses)}</span>}
                {saves.length > 0 && <span className="block truncate text-[10px] text-blue-300">saves {braces(saves)}</span>}
                {step.enabled && missing.length > 0 && <span className="block truncate text-[10px] text-amber-300">not defined: {braces(missing)}</span>}
                {step.enabled && problem && <span className="block truncate text-[10px] text-red-300">{problem}</span>}
                {notes.length > 0 && <span className="block truncate text-[10px] text-(--c-626b7a)">{notes.join(' · ')}</span>}
              </span>
            </>
          );
          const rowClass = `flex w-full gap-2 py-1 pl-9 pr-3 text-left text-[11px] ${step.enabled ? '' : 'opacity-50'}`;
          return (
            <li key={step.id}>
              {step.kind === 'request' && request ? (
                <button type="button" title={`Open the request\n${target}`} onClick={() => openItem('http:request', step.nodeId)} className={`${rowClass} hover:bg-(--c-202530)`}>
                  {content}
                </button>
              ) : (
                <div title={target || undefined} className={rowClass}>
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
