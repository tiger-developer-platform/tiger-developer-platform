import type { LoadPlan, LoadRunDetail } from '@tiger-developer-platform/contracts';
import { createLoadConfig, DEFAULT_LOAD_CONFIG } from '@tiger-developer-platform/http-engine/load';
import { createRunFile } from '@tiger-developer-platform/http-engine/run-file';
import { importedRequestIds, jmeterCollection, jmeterScenario } from '@tiger-developer-platform/http-engine/jmeter';
import { createLoadBundle, loadBundleProblem } from '@tiger-developer-platform/http-engine/load-bundle';
import { runOutcome } from '@tiger-developer-platform/http-engine/load-report';
import { createDefinition, definitionJson } from '@tiger-developer-platform/http-engine/scenario';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useChatLink } from '../../core/ai/chatLink';
import { ApiError, errorMessage } from '../../core/api/client';
import { Gauge, Loader2 } from '../../core/icons';
import { notifyDataChanged } from '../../core/lib/dataChanges';
import { alertDialog, confirmDialog } from '../../core/lib/dialogs';
import { downloadRunFile } from '../../core/lib/runFile';
import type { MenuEntry } from '../../core/lib/menu';
import type { ModuleWorkbench, ShellApi } from '../../core/workbench/types';
import { loadApi } from './api';
import JMeterImportDialog, { type JMeterChoice } from './components/JMeterImportDialog';
import LoadPlansPanel, { type LoadPlansActions } from './components/LoadPlansPanel';
import LoadPlanView from './components/LoadPlanView';
import { loadRunAttachment } from './lib/aiReport';
import { createLoadTab, isLoadDirty, isLoadTab, isRunning, loadSnapshot, type LoadPlanTab, type LoadSection } from './tabs';
import { useLoadCatalog } from './useLoadCatalog';

const POLL_MS = 1000;

/** The saved plans (loaded from the service); every change reloads the list. */
function usePlans() {
  const [plans, setPlans] = useState<LoadPlan[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setPlans(await loadApi.plans());
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure, 'Load tests could not be loaded.'));
    }
  }, []);

  useEffect(() => {
    let live = true;
    loadApi
      .plans()
      .then((loaded) => live && setPlans(loaded))
      .catch((failure: unknown) => live && setError(errorMessage(failure, 'Load tests could not be loaded.')));
    return () => {
      live = false;
    };
  }, []);

  return { plans, error, reload };
}

/** Points of a run polled again: the new seconds are added to those already received. */
const mergeRun = (previous: LoadRunDetail | null, next: LoadRunDetail): LoadRunDetail =>
  previous && previous.id === next.id
    ? { ...next, points: [...previous.points.filter((point) => !next.points.some((item) => item.second === point.second)), ...next.points] }
    : next;

type Store = ShellApi<LoadPlanTab>['tabs'];

const findTab = (store: Store, id: string) => store.tabsRef.current.find((tab): tab is LoadPlanTab => tab.id === id && isLoadTab(tab)) ?? null;

/** Shows the run of the plan going on in the service, if any (after a reload or in another window). */
async function attachActive(store: Store, tabId: string, planId: string) {
  try {
    const active = (await loadApi.active()).find((run) => run.planId === planId);
    if (!active) return;
    const detail = await loadApi.run(active.id);
    if (findTab(store, tabId)?.run?.id !== detail.id) store.updateTab<LoadPlanTab>(tabId, { run: detail, runError: null });
  } catch {
    // The service is not reachable: the tab shows no run.
  }
}

/** Polls the runs going on once; `finished` is called when one of them ends. */
async function pollRuns(store: Store, finished: () => void) {
  const polled = store.tabsRef.current.filter((tab): tab is LoadPlanTab => isLoadTab(tab) && tab.run?.status === 'running');
  await Promise.all(
    polled.map(async (tab) => {
      const run = tab.run!;
      try {
        const after = run.points[run.points.length - 1]?.second ?? 0;
        const next = await loadApi.run(run.id, after);
        const latest = findTab(store, tab.id)?.run ?? null;
        if (latest?.id !== run.id) return;
        store.updateTab<LoadPlanTab>(tab.id, { run: mergeRun(latest, next) });
        if (next.status !== 'running') finished();
      } catch (failure) {
        if (failure instanceof ApiError && failure.status === 404) {
          store.updateTab<LoadPlanTab>(tab.id, { run: { ...run, status: 'error', error: 'The run was lost: the local service stopped.' } });
        }
      }
    }),
  );
}

export function useLoadWorkbench(shell: ShellApi<LoadPlanTab>): ModuleWorkbench<LoadPlanTab> {
  const store = shell.tabs;
  const { plans, error, reload } = usePlans();
  const catalog = useLoadCatalog();
  const [importing, setImporting] = useState(false);
  const tabs = store.tabs.filter(isLoadTab);
  const activeTab = tabs.find((tab) => tab.id === store.activeTabId) ?? null;

  const update = (id: string, patch: Partial<LoadPlanTab>) => store.updateTab<LoadPlanTab>(id, patch);
  const current = (id: string) => findTab(store, id);

  // Tabs restored with the window get the runs still going on.
  const attached = useRef(false);
  useEffect(() => {
    if (attached.current) return;
    attached.current = true;
    for (const tab of store.tabsRef.current) if (isLoadTab(tab) && tab.planId) void attachActive(store, tab.id, tab.planId);
  }, [store]);

  // Polls the runs going on, once a second.
  const pollingIds = tabs
    .filter((tab) => tab.run?.status === 'running')
    .map((tab) => `${tab.id}:${tab.run!.id}`)
    .join(',');
  useEffect(() => {
    if (!pollingIds) return;
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy) return;
      busy = true;
      void pollRuns(store, () => void reload()).finally(() => {
        busy = false;
      });
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pollingIds, store, reload]);

  const open = (plan: LoadPlan) => {
    const existing = store.tabsRef.current.find((tab) => isLoadTab(tab) && tab.planId === plan.id);
    if (existing) {
      store.setActiveTabId(existing.id);
      return existing.id;
    }
    const tab = createLoadTab(plan);
    store.addTab(tab);
    void attachActive(store, tab.id, plan.id);
    return tab.id;
  };

  /** A new unsaved plan (on the first scenario), beside `after`. */
  const openNew = (after?: string) => {
    const tab = createLoadTab(null);
    const first = catalog.scenarios?.[0];
    const withScenario = first ? { ...tab, scenarioId: first.id, name: `${first.name} load test` } : tab;
    store.addTab(withScenario, { after });
    return withScenario.id;
  };

  const save = async (id: string): Promise<string | null> => {
    const tab = current(id);
    if (!tab) return null;
    const name = tab.name.trim() || 'Load Test';
    const payload = { name, scenarioId: tab.scenarioId, config: tab.config as unknown as Record<string, unknown> };
    try {
      const saved = tab.planId ? await loadApi.updatePlan(tab.planId, payload) : await loadApi.createPlan(payload);
      update(id, { planId: saved.id, name, snapshot: loadSnapshot(name, tab.scenarioId, tab.config) });
      void reload();
      return saved.id;
    } catch (failure) {
      void alertDialog(errorMessage(failure, 'The load test could not be saved.'));
      return null;
    }
  };

  const start = async (id: string) => {
    const tab = current(id);
    if (!tab || isRunning(tab)) return;
    const fail = (runError: string) => update(id, { starting: false, runError, section: 'results' });
    update(id, { starting: true, runError: null });
    // A new plan is saved first: runs are kept with their plan.
    const planId = tab.planId ?? (await save(id));
    if (!planId) return fail('Save the load test to run it.');
    try {
      // What the run sends is read fresh: requests and environments may have changed in the HTTP client.
      const [scenarios, tree, environments] = await Promise.all([loadApi.scenarios(), loadApi.collections(), loadApi.environments()]);
      void catalog.reload();
      const latest = current(id) ?? tab;
      const scenario = scenarios.find((item) => item.id === latest.scenarioId);
      if (!scenario) return fail('Choose the scenario to load test.');
      const definition = createDefinition(scenario.definition);
      if (!definition.steps.some((step) => step.enabled && step.kind !== 'delay')) return fail(`"${scenario.name}" has no request or query step to run.`);
      const environmentId = latest.config.environment;
      const environment = environmentId === 'none' ? null : (environments.find((item) => item.id === environmentId) ?? null);
      if (environmentId !== 'none' && !environment) return fail('The environment of this load test was deleted: choose another one.');
      const bundle = createLoadBundle(definition, tree, environment);
      const problem = loadBundleProblem(bundle);
      if (problem) return fail(problem);
      const detail = await loadApi.start({
        planId,
        config: latest.config as unknown as Record<string, unknown>,
        scenarioName: scenario.name,
        environmentName: environment?.name ?? null,
        bundle,
      });
      update(id, { starting: false, run: detail, runError: null, section: 'results' });
    } catch (failure) {
      fail(errorMessage(failure, 'The load test could not start.'));
    }
  };

  const stop = async (id: string) => {
    const run = current(id)?.run;
    if (!run || run.status !== 'running') return;
    try {
      await loadApi.stop(run.id);
    } catch (failure) {
      void alertDialog(errorMessage(failure, 'The run could not be stopped.'));
    }
  };

  const showRun = async (id: string, runId: string, section: LoadSection) => {
    try {
      const detail = await loadApi.run(runId);
      update(id, { run: detail, runError: null, section });
    } catch (failure) {
      void alertDialog(errorMessage(failure, 'The run could not be loaded.'));
    }
  };

  /**
   * Saves converted JMeter thread groups, each as a collection with its
   * requests, a scenario and a load test. Resolves to how many were saved: it
   * stops at the first that fails.
   */
  const importJMeter = async (groups: JMeterChoice[]): Promise<number> => {
    const saved: LoadPlan[] = [];
    let created = false;
    let problem: unknown = null;
    try {
      for (const group of groups) {
        created = false;
        saved.push(await saveJMeterGroup(group, () => (created = true)));
      }
    } catch (failure) {
      problem = failure;
    }
    if (saved.length || created) notifyDataChanged('http:collections', 'http:scenarios');
    if (saved.length) {
      await Promise.all([reload(), catalog.reload()]).catch(() => undefined);
      open(saved[0]);
    }
    if (problem) {
      const name = groups[saved.length].imported.name;
      void alertDialog(errorMessage(problem, created ? `The import of "${name}" stopped partway: check its new collection in the HTTP client.` : `"${name}" could not be imported.`));
    }
    return saved.length;
  };

  const saveJMeterGroup = async ({ imported, data }: JMeterChoice, onCreated: () => void): Promise<LoadPlan> => {
    const collection = await loadApi.importCollection(jmeterCollection(imported));
    onCreated();
    const tree = await loadApi.collections();
    const nodeIds = importedRequestIds(tree.nodes, collection.id);
    const scenario = await loadApi.createScenario({ name: imported.name, definition: definitionJson(jmeterScenario(imported, nodeIds, data)) });
    return loadApi.createPlan({ name: `${imported.name} load test`, scenarioId: scenario.id, config: imported.config as unknown as Record<string, unknown> });
  };

  const closeTabsOf = (planId: string) => {
    for (const tab of store.tabsRef.current) if (isLoadTab(tab) && tab.planId === planId) store.closeTab(tab.id);
  };

  const actions: LoadPlansActions = {
    open: (plan) => void open(plan),
    create: async () => {
      const first = catalog.scenarios?.[0];
      try {
        const plan = await loadApi.createPlan({
          name: first ? `${first.name} load test` : 'New Load Test',
          scenarioId: first?.id ?? null,
          config: DEFAULT_LOAD_CONFIG as unknown as Record<string, unknown>,
        });
        await reload();
        open(plan);
        return plan.id;
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The load test could not be created.'));
        return null;
      }
    },
    importJMeter: () => setImporting(true),
    run: (plan) => {
      const id = open(plan);
      // The tab is added on the next render; start once it is there.
      window.setTimeout(() => void start(id), 0);
    },
    rename: async (plan, name) => {
      try {
        await loadApi.updatePlan(plan.id, { name, scenarioId: plan.scenarioId, config: plan.config });
        for (const tab of store.tabsRef.current) {
          if (isLoadTab(tab) && tab.planId === plan.id) {
            const clean = !isLoadDirty(tab);
            update(tab.id, { name, snapshot: clean ? loadSnapshot(name, tab.scenarioId, tab.config) : tab.snapshot });
          }
        }
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The load test could not be renamed.'));
      }
      await reload();
    },
    duplicate: async (plan) => {
      try {
        open(await loadApi.createPlan({ name: `${plan.name} copy`, scenarioId: plan.scenarioId, config: plan.config }));
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The load test could not be copied.'));
      }
      await reload();
    },
    exportRun: async (plan) => {
      const tab = store.tabsRef.current.filter(isLoadTab).find((item) => item.planId === plan.id);
      const config = tab ? tab.config : createLoadConfig(plan.config);
      try {
        const [scenarios, tree, environments] = await Promise.all([loadApi.scenarios(), loadApi.collections(), loadApi.environments()]);
        const scenario = scenarios.find((item) => item.id === (tab ? tab.scenarioId : plan.scenarioId));
        if (!scenario) throw new Error('Choose the scenario to load test first.');
        const environment = environments.find((item) => item.id === config.environment) ?? null;
        if (config.environment !== 'none' && !environment) throw new Error('The environment of this load test was deleted: choose another one.');
        downloadRunFile(createRunFile({ kind: 'load', name: plan.name, scenarioName: scenario.name, definition: createDefinition(scenario.definition), tree, environment, config }));
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The load test could not be exported.'));
      }
    },
    remove: async (plan) => {
      if (!(await confirmDialog({ message: `Delete the load test "${plan.name}" with its saved runs?`, confirmLabel: 'Delete', danger: true }))) return;
      try {
        await loadApi.deletePlan(plan.id);
        closeTabsOf(plan.id);
      } catch (failure) {
        void alertDialog(errorMessage(failure, 'The load test could not be deleted.'));
      }
      await reload();
    },
  };

  // Finished runs on screen can be attached to an AI chat.
  useChatLink({
    sources: () => tabs.flatMap(({ name, run }) => (run && run.status !== 'running' ? [{ group: 'Load Test' as const, label: name || run.scenarioName, load: async () => loadRunAttachment(run) }] : [])),
  });

  const runningPlanIds = new Set(tabs.flatMap((tab) => (isRunning(tab) && tab.planId ? [tab.planId] : [])));
  const dirtyPlanIds = new Set(tabs.flatMap((tab) => (isLoadDirty(tab) && tab.planId ? [tab.planId] : [])));
  const runningTab = tabs.find((tab) => tab.run?.status === 'running');

  const fileMenu: MenuEntry[] = [
    { label: 'New Load Test', onSelect: () => void actions.create() },
    { label: 'Import JMeter Test Plan…', onSelect: () => setImporting(true) },
    ...(activeTab
      ? [
          { label: 'Save Load Test', shortcut: shell.key('saveQuery'), onSelect: () => void save(activeTab.id) },
          isRunning(activeTab)
            ? { label: 'Stop Load Test', onSelect: () => void stop(activeTab.id) }
            : { label: 'Run Load Test', shortcut: 'Ctrl+Enter', onSelect: () => void start(activeTab.id) },
        ]
      : []),
  ];

  return {
    owns: isLoadTab,
    presentTab: (tab) => {
      const dirty = isLoadDirty(tab);
      const finished = tab.run && tab.run.status !== 'running' ? runOutcome(tab.run).tone : null;
      return {
        label: tab.name || 'Load Test',
        title: `Load test ${tab.name}`,
        tooltip: `Load test${tab.run?.status === 'running' ? ' · running' : ''}`,
        icon: <Gauge size={13} className={finished === 'good' ? 'text-emerald-400' : finished === 'bad' ? 'text-red-400' : finished === 'warn' ? 'text-amber-300' : 'text-orange-300'} />,
        renamable: true,
        markers:
          isRunning(tab) || dirty ? (
            <>
              {isRunning(tab) && <Loader2 size={11} className="animate-spin text-blue-400" />}
              {dirty && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" title="Unsaved changes" />}
            </>
          ) : undefined,
      };
    },
    renderTab: (tab) => (
      <LoadPlanView
        tab={tab}
        catalog={catalog}
        saveShortcut={shell.key('saveQuery')}
        onChange={(patch) => update(tab.id, patch)}
        onSave={() => void save(tab.id)}
        onRun={() => void start(tab.id)}
        onStop={() => void stop(tab.id)}
        onShowRun={(runId, section) => void showRun(tab.id, runId, section)}
      />
    ),
    tabMenu: (tab) => [
      { label: 'Save', shortcut: shell.key('saveQuery'), onSelect: () => void save(tab.id) },
      isRunning(tab) ? { label: 'Stop', onSelect: () => void stop(tab.id) } : { label: 'Run', onSelect: () => void start(tab.id) },
      { separator: true },
    ],
    canCloseTab: async (tab) =>
      !isLoadDirty(tab) || confirmDialog({ message: `Close "${tab.name}" without saving the changes?`, confirmLabel: "Don't save", danger: true }),
    renameTab: (tab, title) => update(tab.id, { name: title }),
    newTab: (beside) => openNew(beside?.id),
    menus: { file: fileMenu },
    sidebar: {
      label: 'Load Testing',
      icon: <Gauge size={19} />,
      content: (
        <LoadPlansPanel
          plans={plans}
          catalog={catalog}
          error={error ?? catalog.error}
          activeId={activeTab?.planId ?? null}
          runningIds={runningPlanIds}
          dirtyIds={dirtyPlanIds}
          actions={actions}
          onRetry={() => {
            void reload();
            void catalog.reload();
          }}
        />
      ),
    },
    statusBar: runningTab
      ? {
          right: (
            <button type="button" onClick={() => store.setActiveTabId(runningTab.id)} className="flex items-center gap-1.5 hover:text-white" title="Show the load test">
              <Loader2 size={11} className="animate-spin text-blue-400" />
              Load test: {runningTab.run!.points[runningTab.run!.points.length - 1]?.users ?? 0} users
            </button>
          ),
        }
      : undefined,
    overlays: importing ? <JMeterImportDialog onImport={importJMeter} onClose={() => setImporting(false)} /> : null,
    searchPlaceholder: 'Search load tests',
  };
}
