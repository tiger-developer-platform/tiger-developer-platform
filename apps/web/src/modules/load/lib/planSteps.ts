import type { HttpCollectionsTree, HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';
import { inheritedAuthOf, preRequestScripts } from '@tiger-developer-platform/http-engine/collection-tree';
import { generatedVariable } from '@tiger-developer-platform/http-engine/generated';
import {
  createRequest,
  resolveVariables,
  unresolvedVariables,
  variableNames,
  variablesOf,
  withInheritedAuth,
  type HttpRequestDraft,
  type Variables,
} from '@tiger-developer-platform/http-engine/request';
import { locationOf, type ScenarioDefinition, type ScenarioStep } from '@tiger-developer-platform/http-engine/scenario';
import { describeCondition } from '@tiger-developer-platform/http-engine/scenario-flow';
import { scriptVariableNames } from '@tiger-developer-platform/http-engine/script';

/*
 * What a load test runs, told before it runs: its steps with the addresses
 * they send to, the values they pass on and what is missing.
 */

export interface PlanStep {
  step: ScenarioStep;
  /** Its place in the scenario, from 1. */
  number: number;
  name: string;
  /** The saved request it sends (null: deleted, or not a request step). */
  request: HttpRequestDraft | null;
  /** "Collection / Folder" of the request. */
  location: string;
  /** The address or query, with the variables known before the run filled in (secrets masked). */
  target: string;
  /** Variables it takes from earlier steps, scripts or the data file. */
  uses: string[];
  /** Variables it saves for the next steps. */
  saves: string[];
  checks: number;
  /** Condition, tries and "off". */
  facts: string[];
  /** Variables that nothing defines: they are sent as written. */
  missing: string[];
  /** Why it cannot run. */
  problem: string | null;
}

export function stepName(step: ScenarioStep, tree: HttpCollectionsTree | null): string {
  if (step.kind === 'delay') return `Wait ${step.ms} ms`;
  if (step.label.trim()) return step.label.trim();
  if (step.kind === 'query') return 'Query';
  return tree?.nodes.find((node) => node.id === step.nodeId)?.name ?? 'Deleted request';
}

type VariableOwner = { variables: HttpEnvironmentVariable[] } | null | undefined;

/** Variables of a collection or environment, without the values of secrets. */
const maskedOf = (owner: VariableOwner): Variables =>
  variablesOf(owner && { variables: owner.variables.map((variable) => (variable.secret ? { ...variable, value: '••••••' } : variable)) });

export function describeSteps(definition: ScenarioDefinition, tree: HttpCollectionsTree | null, environment: VariableOwner): PlanStep[] {
  const nodesById = new Map((tree?.nodes ?? []).map((node) => [node.id, node]));
  const collectionOf = (nodeId: string) => {
    const node = nodesById.get(nodeId);
    return node && tree?.collections.find((collection) => collection.id === node.collectionId);
  };
  // As in a run: queries see the variables of every collection of the scenario, the first one's first.
  const allCollections: Variables = {};
  for (const step of [...definition.steps].reverse()) {
    if (step.enabled && step.kind === 'request') Object.assign(allCollections, maskedOf(collectionOf(step.nodeId)));
  }
  /** Set while the scenario runs, so far. */
  const runtime = new Set(definition.data?.columns ?? []);

  return definition.steps.map((step, index) => {
    const base = { step, number: index + 1, name: stepName(step, tree), location: '', facts: step.enabled ? [] : ['off'], uses: [], saves: [], checks: 0, missing: [], problem: null };
    if (step.kind === 'delay') return { ...base, request: null, target: '' };

    const node = step.kind === 'request' ? nodesById.get(step.nodeId) : undefined;
    const collection = step.kind === 'request' ? collectionOf(step.nodeId) : undefined;
    const request = node?.kind === 'request' && collection ? createRequest(node.request) : null;
    const known: Variables = {
      ...(step.kind === 'query' ? allCollections : maskedOf(collection)),
      ...maskedOf(environment),
      ...variablesOf(definition),
    };
    const available = new Set(runtime);
    if (node && collection && request) for (const name of scriptVariableNames(preRequestScripts(node, collection, nodesById, request))) available.add(name);
    // Values set during the run win over stored ones, which are only what an earlier run left.
    const stored = Object.fromEntries(Object.entries(known).filter(([name]) => !available.has(name)));

    const open =
      step.kind === 'query'
        ? variableNames(resolveVariables(step.query, stored)).filter((name) => !(name in stored) && !generatedVariable(name))
        : node && collection && request
          ? unresolvedVariables(withInheritedAuth(request, inheritedAuthOf(node, collection, nodesById).auth), stored)
          : [];
    const own = step.kind === 'request' && step.requestChecks ? request : null;
    const saves = [...(own?.extracts ?? []), ...step.extracts].flatMap((row) => (row.enabled && row.variable.trim() ? [row.variable.trim()] : []));
    if (step.enabled) for (const name of [...available, ...saves]) runtime.add(name);

    return {
      ...base,
      request,
      location: node && collection ? locationOf(node, nodesById, collection.name) : '',
      target: resolveVariables(step.kind === 'query' ? step.query : (request?.url ?? ''), stored),
      uses: open.filter((name) => available.has(name)),
      saves: [...new Set(saves)],
      checks: [...(own?.tests ?? []), ...step.tests].filter((row) => row.enabled).length,
      facts: [
        ...(step.condition?.variable.trim() ? [describeCondition(step.condition)] : []),
        ...(step.retry.attempts > 1 ? [`up to ${step.retry.attempts} tries`] : []),
        ...base.facts,
      ],
      missing: open.filter((name) => !available.has(name)),
      problem: !tree
        ? null
        : step.kind === 'request' && !request
          ? 'The request was deleted from its collection.'
          : step.kind === 'request' && !request?.url.trim()
            ? 'The request has no address.'
            : step.kind === 'query' && !step.connectionId
              ? 'No database connection is chosen.'
              : null,
    };
  });
}
