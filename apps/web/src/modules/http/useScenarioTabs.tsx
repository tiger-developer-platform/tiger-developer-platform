import type {
  HttpCollection,
  HttpCollectionNode,
  HttpCollectionsTree,
  HttpEnvironment,
  HttpEnvironmentVariable,
  HttpScenario,
  HttpScenarioRunSummary,
  HttpSendRequest,
} from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../core/api/client';
import { ListChecks, Loader2 } from '../../core/icons';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import { downloadRunFile } from '../../core/lib/runFile';
import type { MenuEntry } from '../../core/lib/menu';
import type { TabPresentation } from '../../core/workbench/types';
import type { TabStore } from '../../core/workbench/useTabStore';
import { connectionsApi } from '../database/api/connections';
import { queriesApi } from '../database/api/queries';
import { httpApi } from './api';
import ScenarioView, { type StepRequestInfo } from './components/ScenarioView';
import type { ScenariosActions } from './components/ScenariosPanel';
import { useDatabaseConnections } from './hooks/useDatabaseConnections';
import type { Environments } from './hooks/useEnvironments';
import type { Scenarios } from './hooks/useScenarios';
import { createRequest, variablesOf, type Variables } from '@tiger-developer-platform/http-engine/request';
import type { RunItem } from '@tiger-developer-platform/http-engine/runner';
import { QUERY_MAX_ROWS } from '@tiger-developer-platform/http-engine/scenario-query';
import {
  createDefinition,
  createResults,
  definitionJson,
  locationOf,
  requestStep,
  runScenario,
  type ResolvedRequest,
  type ScenarioStepResult,
} from '@tiger-developer-platform/http-engine/scenario';
import { createRunFile } from '@tiger-developer-platform/http-engine/run-file';
import { moveToCollection } from '@tiger-developer-platform/http-engine/scenario-variables';
import type { ScriptOutcome } from '@tiger-developer-platform/http-engine/script';
import type { VariableScope } from '@tiger-developer-platform/http-engine/tests';
import {
  createScenarioTab,
  isScenarioDirty,
  isScenarioTab,
  runningScenarios,
  scenarioSnapshot,
  type HttpModuleTab,
  type ScenarioTab,
} from './tabs';

export function presentScenarioTab(tab: ScenarioTab): TabPresentation {
  const dirty = isScenarioDirty(tab);
  const failed = tab.summary ? tab.summary.failedSteps > 0 : false;
  return {
    label: tab.name || 'Scenario',
    title: `Scenario ${tab.name}`,
    tooltip: `Scenario · ${tab.definition.steps.length} ${tab.definition.steps.length === 1 ? 'step' : 'steps'}`,
    icon: <ListChecks size={13} className={tab.summary && !tab.running ? (failed ? 'text-red-400' : 'text-emerald-400') : 'text-violet-300'} />,
    renamable: true,
    markers:
      tab.running || dirty ? (
        <>
          {tab.running && <Loader2 size={11} className="animate-spin text-blue-400" />}
          {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="Unsaved changes" />}
        </>
      ) : undefined,
  };
}

interface ScenarioTabsOptions {
  store: TabStore<HttpModuleTab>;
  scenarios: Scenarios;
  tree: HttpCollectionsTree | null;
  nodesById: Map<string, HttpCollectionNode>;
  environments: Environments;
  saveShortcut: string | undefined;
  /** Opens the variables of a collection. */
  editCollection: (collection: HttpCollection) => void;
  /** Resolves to false when it failed (the user was told). */
  saveCollectionVariables: (collection: HttpCollection, variables: HttpEnvironmentVariable[]) => Promise<boolean>;
  /** The request for the service (inherited auth and files filled in). */
  prepare: (item: RunItem, variables: Variables) => Promise<HttpSendRequest>;
  /** Runs a request's pre-request scripts with the run's variables (null: it has none). */
  preRequest: (
    item: RunItem,
    variables: Record<VariableScope, Variables>,
    iteration: number,
    signal: AbortSignal,
    environmentName: string | null,
    data: Variables | null,
  ) => Promise<ScriptOutcome | null>;
  openRequest: (node: HttpCollectionNode) => void;
  onManageEnvironments: () => void;
}

/** Scenario tabs of the HTTP client: editing, saving and running test scenarios. */
export function useScenarioTabs({
  store,
  scenarios,
  tree,
  nodesById,
  environments,
  saveShortcut,
  editCollection,
  saveCollectionVariables,
  prepare,
  preRequest,
  openRequest,
  onManageEnvironments,
}: ScenarioTabsOptions) {
  const tabs = store.tabs.filter(isScenarioTab);
  const connections = useDatabaseConnections();
  const tabById = (id: string) => store.tabsRef.current.find((tab): tab is ScenarioTab => tab.id === id && isScenarioTab(tab));
  const update = (id: string, patch: Partial<ScenarioTab>) => store.updateTab<ScenarioTab>(id, patch);
  const tabsOf = (scenarioId: string) => store.tabsRef.current.filter((tab): tab is ScenarioTab => isScenarioTab(tab) && tab.scenarioId === scenarioId);

  const resolve = (nodeId: string): ResolvedRequest | null => {
    const node = nodesById.get(nodeId);
    const collection = node ? tree?.collections.find((item) => item.id === node.collectionId) : undefined;
    if (!node || node.kind !== 'request' || !collection) return null;
    const location = locationOf(node, nodesById, collection.name);
    return { node, request: createRequest(node.request), folder: location.split(' / ').slice(1).join(' / '), collectionId: collection.id, location };
  };

  const requestInfo = (nodeId: string): StepRequestInfo | null => {
    const found = resolve(nodeId);
    if (!found) return null;
    return {
      name: found.node.name,
      method: found.request.method,
      url: found.request.url,
      location: found.location,
      checks: found.request.tests.filter((row) => row.enabled).length,
      saves: found.request.extracts.filter((row) => row.enabled).length,
    };
  };

  /** The environment a scenario runs with (null: none). */
  const environmentOf = (tab: ScenarioTab): HttpEnvironment | null => {
    const choice = tab.definition.environment;
    if (choice === 'none') return null;
    if (choice === 'active') return environments.active;
    return environments.environments.find((environment) => environment.id === choice) ?? null;
  };

  const open = (scenario: Pick<HttpScenario, 'id' | 'name' | 'definition'>) => {
    const existing = tabsOf(scenario.id)[0];
    if (existing) {
      store.setActiveTabId(existing.id);
      return existing.id;
    }
    const tab = createScenarioTab(scenario);
    store.addTab(tab);
    return tab.id;
  };

  /** Adds saved requests as steps at the end of a scenario (left unsaved in its tab), or saves them as a new scenario. */
  const addRequests = async (scenario: HttpScenario | null, nodeIds: string[], name: string) => {
    const steps = nodeIds.map((nodeId) => requestStep(nodeId));
    if (!scenario) {
      const created = await scenarios.change(() => httpApi.createScenario({ name, definition: definitionJson({ ...createDefinition(), steps }) }));
      if (created) open(created);
      return;
    }
    const existing = tabsOf(scenario.id)[0];
    const tab = existing ?? createScenarioTab(scenario);
    const patch = { definition: { ...tab.definition, steps: [...tab.definition.steps, ...steps] }, section: 'steps' as const, selectedStepId: steps[0]?.id ?? null };
    if (existing) {
      update(existing.id, patch);
      store.setActiveTabId(existing.id);
    } else {
      store.addTab({ ...tab, ...patch });
    }
  };

  const save = async (id: string) => {
    const tab = tabById(id);
    if (!tab) return false;
    const name = tab.name.trim() || 'Untitled scenario';
    const saved = await scenarios.change(() => httpApi.updateScenario(tab.scenarioId, { name, definition: definitionJson(tab.definition) }));
    if (!saved) return false;
    const definition = createDefinition(saved.definition);
    for (const other of tabsOf(tab.scenarioId)) {
      update(other.id, other.id === id ? { name: saved.name, snapshot: scenarioSnapshot(saved.name, definition) } : { snapshot: scenarioSnapshot(saved.name, definition) });
    }
    return true;
  };

  /** Collections of the scenario's requests, in step order. */
  const collectionsOf = (tab: ScenarioTab): HttpCollection[] => {
    const ids = new Set(tab.definition.steps.flatMap((step) => (step.enabled && step.kind === 'request' ? (nodesById.get(step.nodeId)?.collectionId ?? []) : [])));
    return [...ids].flatMap((id) => tree?.collections.find((collection) => collection.id === id) ?? []);
  };

  /** Moves the scenario's variables to its collection (the scenario's part is left unsaved in its tab). */
  const moveVariables = async (id: string, collection: HttpCollection) => {
    const rows = tabById(id)?.definition.variables ?? [];
    if (!(await saveCollectionVariables(collection, moveToCollection(rows, collection.variables).collection))) return;
    const tab = tabById(id);
    if (tab) update(id, { definition: { ...tab.definition, variables: moveToCollection(tab.definition.variables, collection.variables).scenario } });
  };

  const run = async (id: string) => {
    const tab = tabById(id);
    if (!tab || tab.running) return;
    const controller = new AbortController();
    runningScenarios.set(id, controller);
    const environment = environmentOf(tab);
    if (tab.definition.environment !== 'none' && tab.definition.environment !== 'active' && !environment) {
      update(id, { runError: 'The environment of this scenario was deleted: choose another one.', results: [], summary: null, viewedRun: null });
      runningScenarios.delete(id);
      return;
    }
    const startedAt = new Date().toISOString();
    update(id, { running: true, results: [], summary: null, viewedRun: null, runError: null, runStartedAt: startedAt, runEnvironment: environment?.name ?? null });
    // Connections are looked up when the run starts (they are edited in the database module).
    const connectionList = tab.definition.steps.some((step) => step.enabled && step.kind === 'query') ? await connections.reload() : [];
    const results: ScenarioStepResult[] = [];
    // Results arrive faster than renders: they are added together on the next frame.
    let frame: number | null = null;
    const flush = () => {
      frame = null;
      update(id, { results: [...results] });
    };
    try {
      const summary = await runScenario(tab.definition, controller.signal, {
        resolve,
        collectionVariables: (collectionId) => variablesOf(tree?.collections.find((item) => item.id === collectionId)),
        environmentVariables: variablesOf(environment),
        prepare,
        send: (request, signal) => httpApi.send(request, signal),
        preRequest: (item, variables, iteration, signal, data) => preRequest(item, variables, iteration, signal, environment?.name ?? null, data),
        connection: (connectionId) => {
          const found = connectionList.find((connection) => connection.id === connectionId);
          return found ? { name: found.name, type: found.type } : null;
        },
        query: (connectionId, sql, signal) => {
          const queryId = crypto.randomUUID();
          const cancel = () => void queriesApi.cancel(queryId).catch(() => undefined);
          signal.addEventListener('abort', cancel, { once: true });
          return connectionsApi
            .executeQuery(connectionId, { sql, maxRows: QUERY_MAX_ROWS, queryId, skipHistory: true })
            .finally(() => signal.removeEventListener('abort', cancel));
        },
        onResult: (result) => {
          results.push(result);
          frame ??= requestAnimationFrame(flush);
        },
      });
      if (frame !== null) cancelAnimationFrame(frame);
      update(id, { running: false, results: [...results], summary });
      // The run is kept even when the scenario has unsaved changes.
      try {
        await httpApi.addScenarioRun(tab.scenarioId, {
          startedAt,
          totalMs: summary.totalMs,
          steps: summary.steps,
          failedSteps: summary.failedSteps,
          checks: summary.checks,
          failedChecks: summary.failedChecks,
          stopped: summary.stopped,
          environmentName: environment?.name ?? null,
          results: results as unknown as Array<Record<string, unknown>>,
        });
        void scenarios.reload();
      } catch (failure) {
        update(id, { runError: errorMessage(failure, 'The run could not be saved.') });
      }
    } catch (failure) {
      if (frame !== null) cancelAnimationFrame(frame);
      update(id, { running: false, results: [...results], runError: errorMessage(failure, 'The run failed.') });
    } finally {
      if (runningScenarios.get(id) === controller) runningScenarios.delete(id);
    }
  };

  const showRun = async (id: string, summary: HttpScenarioRunSummary) => {
    const tab = tabById(id);
    if (!tab || tab.running) return;
    try {
      const saved = await httpApi.scenarioRun(tab.scenarioId, summary.id);
      update(id, {
        results: createResults(saved.results),
        summary: {
          steps: saved.steps,
          failedSteps: saved.failedSteps,
          checks: saved.checks,
          failedChecks: saved.failedChecks,
          stopped: saved.stopped,
          totalMs: saved.totalMs,
        },
        viewedRun: summary,
        runError: null,
        runStartedAt: summary.startedAt,
        runEnvironment: summary.environmentName,
      });
    } catch (failure) {
      update(id, { runError: errorMessage(failure, 'The run could not be loaded.') });
    }
  };

  const actions: ScenariosActions = {
    open: (scenario) => void open(scenario),
    run: (scenario) => void run(open(scenario)),
    create: async () => {
      const created = await scenarios.change(() => httpApi.createScenario({ name: 'New Scenario', definition: definitionJson(createDefinition()) }));
      if (!created) return null;
      open(created);
      return created.id;
    },
    rename: (scenario, name) =>
      void scenarios.change(() => httpApi.updateScenario(scenario.id, { name, definition: scenario.definition })).then((saved) => {
        if (!saved) return;
        const definition = createDefinition(saved.definition);
        for (const tab of tabsOf(scenario.id)) {
          // Unsaved edits of the definition stay unsaved; the name follows the rename.
          update(tab.id, { name: saved.name, snapshot: scenarioSnapshot(saved.name, definition) });
        }
      }),
    duplicate: (scenario) =>
      void scenarios
        .change(() => httpApi.createScenario({ name: `${scenario.name} copy`, definition: scenario.definition }))
        .then((created) => created && open(created)),
    exportRun: (scenario) => {
      // An open tab may have changes that are not saved: they are what the user sees.
      const tab = tabsOf(scenario.id)[0];
      const definition = tab ? tab.definition : createDefinition(scenario.definition);
      const choice = definition.environment;
      const environment = choice === 'none' ? null : choice === 'active' ? environments.active : (environments.environments.find((item) => item.id === choice) ?? null);
      try {
        if (!tree) throw new Error('The collections are not loaded yet.');
        if (choice !== 'none' && choice !== 'active' && !environment) throw new Error('The environment of this scenario was deleted: choose another one.');
        downloadRunFile(createRunFile({ kind: 'scenario', name: scenario.name, scenarioName: scenario.name, definition, tree, environment }));
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The scenario could not be exported.'));
      }
    },
    remove: async (scenario) => {
      if (!(await confirmDialog({ message: `Delete the scenario "${scenario.name}" with its saved runs?`, confirmLabel: 'Delete', danger: true }))) return;
      const deleted = await scenarios.change(() => httpApi.deleteScenario(scenario.id));
      if (deleted === null) return;
      for (const tab of tabsOf(scenario.id)) store.closeTab(tab.id);
    },
  };

  const activeScenarioId = (() => {
    const active = tabs.find((tab) => tab.id === store.activeTabId);
    return active ? active.scenarioId : null;
  })();

  return {
    tabs,
    actions,
    activeScenarioId,
    runningIds: new Set(tabs.filter((tab) => tab.running).map((tab) => tab.scenarioId)),
    dirtyIds: new Set(tabs.filter(isScenarioDirty).map((tab) => tab.scenarioId)),
    save,
    addRequests,
    run: (id: string) => void run(id),
    present: presentScenarioTab,
    render: (tab: ScenarioTab) => (
      <ScenarioView
        tab={tab}
        tree={tree}
        collections={collectionsOf(tab)}
        onEditCollection={editCollection}
        onMoveVariables={(collection) => void moveVariables(tab.id, collection)}
        requestInfo={requestInfo}
        connections={connections}
        environments={environments}
        dirty={isScenarioDirty(tab)}
        saveShortcut={saveShortcut}
        onChange={(patch) => update(tab.id, patch)}
        onSave={() => void save(tab.id)}
        onRun={() => void run(tab.id)}
        onStop={() => runningScenarios.get(tab.id)?.abort()}
        onOpenRequest={(nodeId) => {
          const node = nodesById.get(nodeId);
          if (node) openRequest(node);
        }}
        onManageEnvironments={onManageEnvironments}
        onLoadRuns={() => httpApi.scenarioRuns(tab.scenarioId)}
        onShowRun={(summary) => void showRun(tab.id, summary)}
        onClearRuns={async () => {
          await scenarios.change(() => httpApi.clearScenarioRuns(tab.scenarioId));
        }}
      />
    ),
    tabMenu: (tab: ScenarioTab): MenuEntry[] => [
      { label: 'Save', shortcut: saveShortcut, onSelect: () => void save(tab.id) },
      { label: tab.running ? 'Stop' : 'Run', onSelect: () => (tab.running ? runningScenarios.get(tab.id)?.abort() : void run(tab.id)) },
      { separator: true },
    ],
    canClose: (tab: ScenarioTab) =>
      !isScenarioDirty(tab) ||
      confirmDialog({ message: `Close "${tab.name}" without saving the changes?`, confirmLabel: "Don't save", danger: true }),
    rename: (tab: ScenarioTab, title: string) => {
      const name = title.trim();
      const stored = scenarios.scenarios?.find((item) => item.id === tab.scenarioId);
      if (name && stored) actions.rename(stored, name);
    },
  };
}
