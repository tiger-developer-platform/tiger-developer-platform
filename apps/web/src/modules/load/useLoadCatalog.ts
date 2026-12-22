import type { HttpCollectionsTree, HttpEnvironment, HttpScenario } from '@tiger-developer-platform/contracts';
import { createRequest, type HttpRequestDraft } from '@tiger-developer-platform/http-engine/request';
import { createDefinition, type ScenarioDefinition } from '@tiger-developer-platform/http-engine/scenario';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { errorMessage } from '../../core/api/client';
import { loadApi } from './api';

export interface StepInfo {
  id: string;
  name: string;
  kind: 'request' | 'query';
}

/** The HTTP client's scenarios, requests and environments a load test uses (read only here). */
export interface LoadCatalog {
  scenarios: HttpScenario[] | null;
  environments: HttpEnvironment[];
  tree: HttpCollectionsTree | null;
  error: string | null;
  reload(): Promise<void>;
  definitionOf(scenarioId: string | null): ScenarioDefinition | null;
  /** Request and query steps of the scenario, by name. */
  stepsOf(scenarioId: string | null): StepInfo[];
}

export function stepName(step: ScenarioDefinition['steps'][number], tree: HttpCollectionsTree | null): string {
  if (step.kind === 'delay') return `Wait ${step.ms} ms`;
  if (step.label.trim()) return step.label.trim();
  if (step.kind === 'query') return 'Query';
  return tree?.nodes.find((node) => node.id === step.nodeId)?.name ?? 'Deleted request';
}

/** The saved request a step sends (null: deleted, or not a request step). */
export function stepRequest(step: ScenarioDefinition['steps'][number], tree: HttpCollectionsTree | null): HttpRequestDraft | null {
  if (step.kind !== 'request') return null;
  const node = tree?.nodes.find((item) => item.id === step.nodeId);
  return node?.request ? createRequest(node.request) : null;
}

export function useLoadCatalog(): LoadCatalog {
  const [scenarios, setScenarios] = useState<HttpScenario[] | null>(null);
  const [environments, setEnvironments] = useState<HttpEnvironment[]>([]);
  const [tree, setTree] = useState<HttpCollectionsTree | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [nextScenarios, nextEnvironments, nextTree] = await Promise.all([loadApi.scenarios(), loadApi.environments(), loadApi.collections()]);
      setScenarios(nextScenarios);
      setEnvironments(nextEnvironments);
      setTree(nextTree);
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, 'Could not load the scenarios.'));
    }
  }, []);

  useEffect(() => {
    let live = true;
    Promise.all([loadApi.scenarios(), loadApi.environments(), loadApi.collections()])
      .then(([nextScenarios, nextEnvironments, nextTree]) => {
        if (!live) return;
        setScenarios(nextScenarios);
        setEnvironments(nextEnvironments);
        setTree(nextTree);
      })
      .catch((caught: unknown) => live && setError(errorMessage(caught, 'Could not load the scenarios.')));
    return () => {
      live = false;
    };
  }, []);

  const definitions = useMemo(() => new Map((scenarios ?? []).map((scenario) => [scenario.id, createDefinition(scenario.definition)])), [scenarios]);

  const definitionOf = useCallback((scenarioId: string | null) => (scenarioId ? (definitions.get(scenarioId) ?? null) : null), [definitions]);

  const stepsOf = useCallback(
    (scenarioId: string | null): StepInfo[] =>
      (definitionOf(scenarioId)?.steps ?? []).flatMap((step) =>
        step.enabled && step.kind !== 'delay' ? [{ id: step.id, name: stepName(step, tree), kind: step.kind }] : [],
      ),
    [definitionOf, tree],
  );

  return { scenarios, environments, tree, error, reload, definitionOf, stepsOf };
}
