import type { LoadPlan, LoadPlanConfig, LoadRunDetail } from '@tiger-developer-platform/contracts';
import { createLoadConfig } from '@tiger-developer-platform/http-engine/load';
import { newId } from '@tiger-developer-platform/http-engine/request';

import type { BaseTab, TabKindDefinition } from '../../core/workbench/types';

export const LOAD_PLAN_KIND = 'load:plan';

export type LoadSection = 'steps' | 'load' | 'thresholds' | 'results' | 'requests' | 'runs';
const SECTIONS: LoadSection[] = ['steps', 'load', 'thresholds', 'results', 'requests', 'runs'];

export interface LoadPlanTab extends BaseTab {
  kind: typeof LOAD_PLAN_KIND;
  /** The saved plan (null: not saved yet). */
  planId: string | null;
  name: string;
  scenarioId: string | null;
  config: LoadPlanConfig;
  /** Name, scenario and config as last saved (JSON), to tell unsaved changes. */
  snapshot: string;
  section: LoadSection;
  /** The run shown (memory only): the one going on, or a saved one. */
  run: LoadRunDetail | null;
  runError: string | null;
  /** The run is being started (the bundle is gathered). */
  starting: boolean;
}

export const loadSnapshot = (name: string, scenarioId: string | null, config: LoadPlanConfig) => JSON.stringify({ name: name.trim(), scenarioId, config });

export const isLoadTab = (tab: BaseTab): tab is LoadPlanTab => tab.kind === LOAD_PLAN_KIND;

export const isLoadDirty = (tab: LoadPlanTab) => loadSnapshot(tab.name, tab.scenarioId, tab.config) !== tab.snapshot;

export const isRunning = (tab: LoadPlanTab) => tab.starting || tab.run?.status === 'running';

export function createLoadTab(plan: Pick<LoadPlan, 'id' | 'name' | 'scenarioId' | 'config'> | null): LoadPlanTab {
  const config = createLoadConfig(plan?.config ?? {});
  const name = plan?.name ?? 'New Load Test';
  const scenarioId = plan?.scenarioId ?? null;
  return {
    kind: LOAD_PLAN_KIND,
    id: newId(),
    planId: plan?.id ?? null,
    name,
    scenarioId,
    config,
    // A new plan counts as changed until it is saved.
    snapshot: plan ? loadSnapshot(name, scenarioId, config) : '',
    section: 'steps',
    run: null,
    runError: null,
    starting: false,
  };
}

const loadPlanKind: TabKindDefinition<LoadPlanTab> = {
  kind: LOAD_PLAN_KIND,
  serialize: (tab) => ({
    kind: tab.kind,
    id: tab.id,
    planId: tab.planId,
    name: tab.name,
    scenarioId: tab.scenarioId,
    config: tab.config as unknown as Record<string, unknown>,
    snapshot: tab.snapshot,
    section: tab.section,
    pinned: tab.pinned,
  }),
  revive: (stored) => {
    const planId = typeof stored.planId === 'string' ? stored.planId : null;
    const tab = createLoadTab(
      planId
        ? {
            id: planId,
            name: typeof stored.name === 'string' ? stored.name : 'Load Test',
            scenarioId: typeof stored.scenarioId === 'string' ? stored.scenarioId : null,
            config: (stored.config ?? {}) as Record<string, unknown>,
          }
        : null,
    );
    return {
      ...tab,
      id: typeof stored.id === 'string' ? stored.id : newId(),
      name: typeof stored.name === 'string' ? stored.name : tab.name,
      scenarioId: typeof stored.scenarioId === 'string' ? stored.scenarioId : null,
      config: createLoadConfig(stored.config ?? {}),
      snapshot: typeof stored.snapshot === 'string' ? stored.snapshot : tab.snapshot,
      section: SECTIONS.find((section) => section === stored.section) ?? 'steps',
      pinned: stored.pinned === true,
    };
  },
  // The run goes on in the service; any window can show it.
  isBlank: (tab) => tab.planId === null && !isLoadDirty({ ...tab, snapshot: loadSnapshot('New Load Test', null, createLoadConfig({})) }),
};

export const loadTabKinds = [loadPlanKind] as Array<TabKindDefinition<LoadPlanTab>>;
