import SubTabs from '../../../core/components/SubTabs';
import { Gauge, Loader2, Play, Save, Square } from '../../../core/icons';
import { formatShortcut } from '../../../core/lib/menu';
import { shortcutFromEvent } from '../../../core/lib/shortcuts';
import { isLoadDirty, isRunning, type LoadPlanTab, type LoadSection } from '../tabs';
import type { LoadCatalog } from '../useLoadCatalog';
import { LoadProfileEditor, ThresholdsEditor } from './LoadSettings';
import PlanOverview from './PlanOverview';
import RunDashboard from './RunDashboard';
import RunRequests from './RunRequests';
import SavedLoadRuns from './SavedLoadRuns';

interface LoadPlanViewProps {
  tab: LoadPlanTab;
  catalog: LoadCatalog;
  saveShortcut?: string;
  onChange: (patch: Partial<LoadPlanTab>) => void;
  onSave: () => void;
  onRun: () => void;
  onStop: () => void;
  onShowRun: (runId: string, section: LoadSection) => void;
}

const selectClass = 'h-7 shrink-0 cursor-pointer rounded border border-(--c-303541) bg-(--c-171b24) px-1.5 text-xs outline-none focus:border-blue-500';

/** A load test: scenario, environment, profile and thresholds, with the run's results. */
export default function LoadPlanView({ tab, catalog, saveShortcut, onChange, onSave, onRun, onStop, onShowRun }: LoadPlanViewProps) {
  const dirty = isLoadDirty(tab);
  const running = isRunning(tab);
  const steps = catalog.stepsOf(tab.scenarioId);
  /** The saved request a step of a run sent, while the scenario still has it. */
  const requestOf = (stepId: string) => {
    const step = catalog.definitionOf(tab.scenarioId)?.steps.find((item) => item.id === stepId);
    return step?.kind === 'request' && catalog.tree?.nodes.some((node) => node.id === step.nodeId) ? step.nodeId : null;
  };
  const scenarios = catalog.scenarios ?? [];
  const environment = tab.config.environment;
  const environmentMissing = environment !== 'none' && !catalog.environments.some((item) => item.id === environment);
  const scenarioMissing = tab.scenarioId !== null && catalog.scenarios !== null && !scenarios.some((item) => item.id === tab.scenarioId);
  const runnable = tab.scenarioId !== null && !scenarioMissing && steps.length > 0;

  return (
    <div
      className="flex h-full flex-col bg-(--c-111318)"
      onKeyDown={(event) => {
        if (saveShortcut && shortcutFromEvent(event.nativeEvent, window.desktopAPI?.platform === 'darwin') === saveShortcut) {
          event.preventDefault();
          event.stopPropagation();
          onSave();
        } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          if (!running && runnable) onRun();
        }
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 text-xs">
        <Gauge size={15} className="shrink-0 text-orange-300" />
        <input
          aria-label="Load test name"
          value={tab.name}
          spellCheck={false}
          onChange={(event) => onChange({ name: event.target.value })}
          className="h-7 min-w-0 max-w-[360px] flex-1 rounded border border-transparent bg-transparent px-1.5 text-[13px] font-medium text-(--c-e5e7eb) outline-none hover:border-(--c-303541) focus:border-blue-500"
        />
        {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />}
        <span className="flex-1" />
        <select
          aria-label="Scenario"
          title="Scenario the virtual users run"
          value={tab.scenarioId ?? ''}
          disabled={running}
          onChange={(event) => onChange({ scenarioId: event.target.value || null })}
          className={`${selectClass} max-w-[240px] ${tab.scenarioId && !scenarioMissing ? 'text-(--c-d1d5db)' : 'text-(--c-858d9b)'}`}
        >
          <option value="">Choose a scenario</option>
          {scenarios.map((scenario) => (
            <option key={scenario.id} value={scenario.id}>
              {scenario.name}
            </option>
          ))}
          {scenarioMissing && <option value={tab.scenarioId!}>Deleted scenario</option>}
        </select>
        <select
          aria-label="Environment of the run"
          title="Environment the requests use"
          value={environment}
          disabled={running}
          onChange={(event) => onChange({ config: { ...tab.config, environment: event.target.value } })}
          className={`${selectClass} max-w-[200px] ${environment === 'none' ? 'text-(--c-858d9b)' : 'text-emerald-300'}`}
        >
          <option value="none">No environment</option>
          {catalog.environments.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
          {environmentMissing && <option value={environment}>Deleted environment</option>}
        </select>
        <div className="h-4 w-px bg-(--c-2b303b)" />
        <button
          type="button"
          onClick={onSave}
          title={`Save${saveShortcut ? ` (${formatShortcut(saveShortcut)})` : ''}`}
          className={`flex shrink-0 items-center gap-1.5 rounded px-2 py-1 ${
            dirty ? 'text-(--c-d1d5db) hover:bg-(--c-252a34) hover:text-white' : 'text-(--c-626b7a) hover:bg-(--c-252a34)'
          }`}
        >
          <Save size={13} />
          Save
        </button>
        {running ? (
          <button
            type="button"
            onClick={onStop}
            disabled={tab.starting}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-(--c-343a46) px-3 font-medium text-[white] hover:bg-(--c-4b5563) disabled:opacity-60"
          >
            {tab.starting ? <Loader2 size={12} className="animate-spin" /> : <Square size={12} />}
            {tab.starting ? 'Starting' : 'Stop'}
          </button>
        ) : (
          <button
            type="button"
            onClick={onRun}
            disabled={!runnable}
            title={!tab.scenarioId ? 'Choose a scenario first' : !runnable ? 'The scenario has no request or query step' : `Run (${formatShortcut('Ctrl+Enter')})`}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-3 font-medium text-[white] hover:bg-blue-500 disabled:cursor-default disabled:bg-(--c-2b303b) disabled:text-(--c-626b7a)"
          >
            <Play size={12} />
            Run
          </button>
        )}
      </div>

      <SubTabs<LoadSection>
        label="Load test"
        value={tab.section}
        onChange={(section) => onChange({ section })}
        items={[
          { id: 'steps', label: 'Steps', badge: steps.length || null },
          { id: 'load', label: 'Load' },
          { id: 'thresholds', label: 'Thresholds', badge: tab.config.thresholds.filter((item) => item.enabled).length || null },
          { id: 'results', label: 'Results', badge: tab.run?.status === 'running' ? 'live' : null },
          { id: 'requests', label: 'Requests' },
          { id: 'runs', label: 'Saved runs' },
        ]}
      />
      <div className="min-h-0 flex-1">
        {tab.section === 'steps' && <PlanOverview scenarioId={tab.scenarioId} config={tab.config} run={tab.run} catalog={catalog} />}
        {tab.section === 'load' && <LoadProfileEditor config={tab.config} onChange={(config) => onChange({ config })} />}
        {tab.section === 'thresholds' && (
          <ThresholdsEditor thresholds={tab.config.thresholds} steps={steps} onChange={(thresholds) => onChange({ config: { ...tab.config, thresholds } })} />
        )}
        {tab.section === 'results' &&
          (tab.runError ? (
            <p className="p-6 text-center text-xs text-red-300">{tab.runError}</p>
          ) : tab.run ? (
            <RunDashboard run={tab.run} requestOf={requestOf} />
          ) : (
            <p className="p-6 text-center text-xs text-(--c-626b7a)">
              {tab.starting ? 'Starting the run…' : 'Run the load test to see its results here, live.'}
            </p>
          ))}
        {tab.section === 'requests' &&
          (tab.run ? (
            <RunRequests key={`${tab.run.id}-${tab.run.status}`} run={tab.run} />
          ) : (
            <p className="p-6 text-center text-xs text-(--c-626b7a)">Run the load test, or choose one of its saved runs, to see each request here.</p>
          ))}
        {tab.section === 'runs' && (
          <SavedLoadRuns key={`${tab.planId}-${tab.run?.id ?? ''}-${tab.run?.status ?? ''}`} planId={tab.planId} viewedId={tab.run?.id ?? null} onShow={onShowRun} />
        )}
      </div>
    </div>
  );
}
