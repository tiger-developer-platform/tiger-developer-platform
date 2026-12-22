import { variableNames, type HttpRequestDraft } from '@tiger-developer-platform/http-engine/request';
import type { ScenarioStep } from '@tiger-developer-platform/http-engine/scenario';
import { describeCondition } from '@tiger-developer-platform/http-engine/scenario-flow';

import { Database, Timer } from '../../../core/icons';
import { METHOD_COLORS, methodShort } from '../../../core/lib/methodStyle';
import { stepName, stepRequest, type LoadCatalog } from '../useLoadCatalog';

/** Everything of a request that can hold {{variables}}. */
const requestText = (request: HttpRequestDraft) =>
  JSON.stringify([
    request.url,
    request.headers.filter((row) => row.enabled),
    request.bodyMode === 'form'
      ? request.form.filter((row) => row.enabled)
      : request.bodyMode === 'multipart'
        ? request.multipart.filter((row) => row.enabled)
        : request.bodyMode === 'graphql'
          ? request.graphql
          : request.bodyMode === 'none'
            ? ''
            : request.body,
    request.auth,
  ]);

const savesOf = (step: ScenarioStep, request: HttpRequestDraft | null) =>
  step.kind === 'delay'
    ? []
    : [...(step.kind === 'request' && step.requestChecks ? (request?.extracts ?? []) : []), ...step.extracts].flatMap((row) =>
        row.enabled && row.variable.trim() ? [row.variable.trim()] : [],
      );

/** What a load test runs: the steps of its scenario, in order, with the values they pass on. */
export default function PlanSteps({ scenarioId, catalog }: { scenarioId: string | null; catalog: LoadCatalog }) {
  const noteClass = 'py-1.5 pl-9 pr-3 text-[11px] text-(--c-626b7a)';
  const definition = catalog.definitionOf(scenarioId);
  if (!scenarioId) return <p className={noteClass}>No scenario chosen.</p>;
  if (!catalog.scenarios) return <p className={noteClass}>Loading…</p>;
  if (!definition) return <p className={noteClass}>The scenario was deleted.</p>;
  const name = catalog.scenarios.find((scenario) => scenario.id === scenarioId)?.name;
  const steps = definition.steps.map((step) => ({ step, request: stepRequest(step, catalog.tree) }));
  const saved = new Set(steps.flatMap(({ step, request }) => (step.enabled ? savesOf(step, request) : [])));

  return (
    <div className="pb-1.5">
      <p className="truncate pl-9 pr-3 pt-1 text-[10.5px] text-(--c-626b7a)">Scenario: {name}</p>
      {steps.length === 0 && <p className={noteClass}>The scenario has no steps.</p>}
      <ol aria-label={`Steps of ${name}`}>
        {steps.map(({ step, request }) => {
          const saves = savesOf(step, request);
          const uses = (step.kind === 'query' ? variableNames(step.query) : request ? variableNames(requestText(request)) : []).filter((variable) => saved.has(variable));
          const checks =
            step.kind === 'delay' ? 0 : [...(step.kind === 'request' && step.requestChecks ? (request?.tests ?? []) : []), ...step.tests].filter((row) => row.enabled).length;
          const detail = step.kind === 'request' ? (request?.url ?? '') : step.kind === 'query' ? step.query : '';
          const facts = [
            checks ? `${checks} ${checks === 1 ? 'check' : 'checks'}` : '',
            step.kind !== 'delay' && step.condition ? describeCondition(step.condition) : '',
            step.enabled ? '' : 'off',
          ].filter(Boolean);
          return (
            <li key={step.id} title={detail || undefined} className={`flex gap-2 py-1 pl-9 pr-3 text-[11px] ${step.enabled ? '' : 'opacity-50'}`}>
              <span className="flex w-7 shrink-0 justify-start pt-px">
                {step.kind === 'delay' ? (
                  <Timer size={12} className="text-(--c-858d9b)" />
                ) : step.kind === 'query' ? (
                  <Database size={12} className="text-sky-400" />
                ) : (
                  <span className={`font-mono text-[9.5px] font-bold ${request ? METHOD_COLORS[request.method] : 'text-red-400'}`}>{request ? methodShort(request.method) : '!'}</span>
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-(--c-aab1bd)">{stepName(step, catalog.tree)}</span>
                {detail && <span className="block truncate font-mono text-[10px] text-(--c-626b7a)">{detail}</span>}
                {uses.length > 0 && <span className="block truncate text-[10px] text-(--c-858d9b)">uses {uses.map((variable) => `{{${variable}}}`).join(', ')}</span>}
                {saves.length > 0 && <span className="block truncate text-[10px] text-blue-300">saves {saves.map((variable) => `{{${variable}}}`).join(', ')}</span>}
                {facts.length > 0 && <span className="block truncate text-[10px] text-(--c-626b7a)">{facts.join(' · ')}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
