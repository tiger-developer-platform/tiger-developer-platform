import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { HttpCollectionsTree, HttpMethod, HttpScenarioRunSummary } from '@tiger-developer-platform/contracts';

import { labelClass } from '../../../core/components/Modal';
import ResizeHandle from '../../../core/components/ResizeHandle';
import { NumberField, Toggle } from '../../../core/components/settingsControls';
import {
  AlertTriangle,
  Check,
  Copy,
  Database,
  ExternalLink,
  GripVertical,
  ListChecks,
  Loader2,
  Play,
  Plus,
  Save,
  Settings2,
  Square,
  Timer,
  Trash2,
  X,
} from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { formatShortcut } from '../../../core/lib/menu';
import { shortcutFromEvent } from '../../../core/lib/shortcuts';
import type { DatabaseConnections } from '../hooks/useDatabaseConnections';
import type { Environments } from '../hooks/useEnvironments';
import { formatDuration, newId } from '@tiger-developer-platform/http-engine/request';
import {
  delayStep,
  iterationCount,
  MAX_DELAY_MS,
  MAX_ITERATIONS,
  queryStep,
  requestStep,
  type QueryStep,
  type RequestStep,
  type ScenarioDefinition,
  type ScenarioStep,
} from '@tiger-developer-platform/http-engine/scenario';
import type { ScenarioSection, ScenarioTab } from '../tabs';
import { describeCondition } from '@tiger-developer-platform/http-engine/scenario-flow';
import { queryTitle } from '@tiger-developer-platform/http-engine/scenario-query';
import { htmlReport, junitReport, reportFileName, type ReportRun } from '@tiger-developer-platform/http-engine/scenario-report';
import { downloadText } from '../../../core/lib/download';
import KeyValueEditor from './KeyValueEditor';
import { METHOD_COLORS, methodShort } from '../../../core/lib/methodStyle';
import RequestPickerDialog from './RequestPickerDialog';
import ScenarioDataPanel from './ScenarioDataPanel';
import StepFlowEditor from './StepFlowEditor';
import ScenarioResults from './ScenarioResults';
import SubTabs from '../../../core/components/SubTabs';
import TestsEditor from './TestsEditor';

/** What a step shows of its saved request. */
export interface StepRequestInfo {
  name: string;
  method: HttpMethod;
  url: string;
  /** "Collection / Folder". */
  location: string;
  checks: number;
  saves: number;
}

interface ScenarioViewProps {
  tab: ScenarioTab;
  tree: HttpCollectionsTree | null;
  /** The saved request of a step (null: deleted). */
  requestInfo: (nodeId: string) => StepRequestInfo | null;
  connections: DatabaseConnections;
  environments: Environments;
  dirty: boolean;
  saveShortcut: string | undefined;
  onChange: (patch: Partial<Pick<ScenarioTab, 'name' | 'definition' | 'section' | 'selectedStepId'>>) => void;
  onSave: () => void;
  onRun: () => void;
  onStop: () => void;
  onOpenRequest: (nodeId: string) => void;
  onManageEnvironments: () => void;
  onLoadRuns: () => Promise<HttpScenarioRunSummary[]>;
  onShowRun: (run: HttpScenarioRunSummary) => void;
  onClearRuns: () => Promise<void>;
}

const DEFAULT_SPLIT = 0.5;

/** A scenario: its steps, variables and settings above, the run report below. */
export default function ScenarioView({
  tab,
  tree,
  requestInfo,
  connections,
  environments,
  dirty,
  saveShortcut,
  onChange,
  onSave,
  onRun,
  onStop,
  onOpenRequest,
  onManageEnvironments,
  onLoadRuns,
  onShowRun,
  onClearRuns,
}: ScenarioViewProps) {
  const { definition } = tab;
  const [split, setSplit] = useState(DEFAULT_SPLIT);
  const areaRef = useRef<HTMLDivElement>(null);
  /** The picker adds steps, or replaces the request of the step with this id. */
  const [picker, setPicker] = useState<{ replace: string | null } | null>(null);
  const update = (patch: Partial<ScenarioDefinition>) => onChange({ definition: { ...definition, ...patch } });
  const setSteps = (steps: ScenarioStep[]) => update({ steps });
  const selected = definition.steps.find((step) => step.id === tab.selectedStepId) ?? null;
  const requestSteps = definition.steps.filter((step) => step.enabled && step.kind !== 'delay').length;
  const connectionName = (id: string) => connections.list?.find((connection) => connection.id === id)?.name ?? null;
  const planned = requestSteps * iterationCount(definition);

  // Results of the run shown, by step: the last one wins (for the list markers).
  const lastResult = new Map(tab.results.map((result) => [result.stepId, result]));

  const addSteps = (steps: ScenarioStep[]) => {
    const at = selected ? definition.steps.indexOf(selected) + 1 : definition.steps.length;
    const next = [...definition.steps];
    next.splice(at, 0, ...steps);
    onChange({ definition: { ...definition, steps: next }, selectedStepId: steps[steps.length - 1]?.id ?? tab.selectedStepId });
  };

  const environmentLabel = (value: string) =>
    value === 'active'
      ? `Selected environment${environments.active ? ` (${environments.active.name})` : ' (none)'}`
      : value === 'none'
        ? 'No environment'
        : (environments.environments.find((environment) => environment.id === value)?.name ?? 'Deleted environment');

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
          if (!tab.running && requestSteps > 0) onRun();
        }
      }}
    >
      {/* Header: name, environment, save and run */}
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-(--c-252a33) px-3 text-xs">
        <ListChecks size={15} className="shrink-0 text-violet-300" />
        <input
          aria-label="Scenario name"
          value={tab.name}
          spellCheck={false}
          onChange={(event) => onChange({ name: event.target.value })}
          className="h-7 min-w-0 max-w-[420px] flex-1 rounded border border-transparent bg-transparent px-1.5 text-[13px] font-medium text-(--c-e5e7eb) outline-none hover:border-(--c-303541) focus:border-blue-500"
        />
        {dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" title="Unsaved changes" />}
        <span className="flex-1" />
        <select
          aria-label="Environment of the run"
          value={definition.environment}
          onChange={(event) => update({ environment: event.target.value })}
          title="Environment the scenario runs with"
          className={`h-7 max-w-[240px] shrink-0 cursor-pointer rounded border border-(--c-303541) bg-(--c-171b24) px-1.5 text-xs outline-none focus:border-blue-500 ${
            definition.environment === 'none' ? 'text-(--c-858d9b)' : 'text-emerald-300'
          }`}
        >
          <option value="active">{environmentLabel('active')}</option>
          <option value="none">No environment</option>
          {environments.environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environment.name}
            </option>
          ))}
          {!['active', 'none'].includes(definition.environment) &&
            !environments.environments.some((environment) => environment.id === definition.environment) && (
              <option value={definition.environment}>Deleted environment</option>
            )}
        </select>
        <button
          type="button"
          onClick={onManageEnvironments}
          title="Manage environments"
          aria-label="Manage environments"
          className="shrink-0 rounded p-1 text-(--c-737d8d) hover:bg-(--c-252a34) hover:text-white"
        >
          <Settings2 size={14} />
        </button>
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
        {tab.running ? (
          <button
            type="button"
            onClick={onStop}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-(--c-343a46) px-3 font-medium text-[white] hover:bg-(--c-4b5563)"
          >
            <Square size={12} />
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={onRun}
            disabled={requestSteps === 0}
            title={requestSteps === 0 ? 'Add a request step first' : `Run (${formatShortcut('Ctrl+Enter')})`}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-3 font-medium text-[white] hover:bg-blue-500 disabled:cursor-default disabled:bg-(--c-2b303b) disabled:text-(--c-626b7a)"
          >
            <Play size={12} />
            Run
          </button>
        )}
      </div>

      <div ref={areaRef} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-col" style={{ height: `${split * 100}%` }}>
          <SubTabs<ScenarioSection>
            label="Scenario"
            value={tab.section}
            onChange={(section) => onChange({ section })}
            items={[
              { id: 'steps', label: 'Steps', badge: definition.steps.length || null },
              { id: 'variables', label: 'Variables', badge: definition.variables.filter((row) => row.enabled && row.name).length || null },
              { id: 'data', label: 'Data', badge: definition.data?.rows.length || null },
              { id: 'settings', label: 'Settings' },
              { id: 'runs', label: 'Saved runs' },
            ]}
          />
          <div className="min-h-0 flex-1">
            {tab.section === 'steps' && (
              <div className="grid h-full min-h-0 grid-cols-[minmax(260px,40%)_1fr]">
                <StepList
                  steps={definition.steps}
                  selectedId={tab.selectedStepId}
                  requestInfo={requestInfo}
                  connectionName={connectionName}
                  lastResult={(id) => lastResult.get(id) ?? null}
                  onSelect={(selectedStepId) => onChange({ selectedStepId })}
                  onChange={setSteps}
                  onAddRequests={() => setPicker({ replace: null })}
                  onAddDelay={() => addSteps([delayStep()])}
                  onAddQuery={() => {
                    // The connection of the last query step, else the first one.
                    const last = [...definition.steps].reverse().find((step): step is QueryStep => step.kind === 'query');
                    addSteps([queryStep(last?.connectionId ?? connections.list?.[0]?.id ?? '')]);
                  }}
                  onRemove={(step) => {
                    const index = definition.steps.indexOf(step);
                    const steps = definition.steps.filter((item) => item.id !== step.id);
                    onChange({
                      definition: { ...definition, steps },
                      selectedStepId: tab.selectedStepId === step.id ? (steps[Math.min(index, steps.length - 1)]?.id ?? null) : tab.selectedStepId,
                    });
                  }}
                  onDuplicate={(step) => {
                    const copy: ScenarioStep =
                      step.kind !== 'delay'
                        ? { ...structuredClone(step), id: newId(), tests: step.tests.map((row) => ({ ...row, id: newId() })), extracts: step.extracts.map((row) => ({ ...row, id: newId() })) }
                        : { ...step, id: newId() };
                    const steps = [...definition.steps];
                    steps.splice(definition.steps.indexOf(step) + 1, 0, copy);
                    onChange({ definition: { ...definition, steps }, selectedStepId: copy.id });
                  }}
                />
                <div className="min-h-0 overflow-auto border-l border-(--c-252a33)">
                  {selected ? (
                    <StepDetail
                      step={selected}
                      info={selected.kind === 'request' ? requestInfo(selected.nodeId) : null}
                      connections={connections}
                      onChange={(step) => setSteps(definition.steps.map((item) => (item.id === step.id ? step : item)))}
                      onOpenRequest={onOpenRequest}
                      onReplace={() => setPicker({ replace: selected.id })}
                    />
                  ) : (
                    <p className="p-6 text-center text-xs text-(--c-626b7a)">Select a step to edit it.</p>
                  )}
                </div>
              </div>
            )}
            {tab.section === 'variables' && (
              <div className="h-full overflow-auto">
                <p className="px-3 pt-3 text-[11px] leading-relaxed text-(--c-626b7a)">
                  Test data of the scenario, used as <span className="font-mono">{'{{name}}'}</span> in its requests. They win over the environment and
                  collection values; values saved by steps and data file rows win over them. Keep secrets in an environment. A value of{' '}
                  <span className="font-mono">{'{{$guid}}'}</span> is made once per run, so all steps share it.
                </p>
                <KeyValueEditor
                  rows={definition.variables}
                  onChange={(variables) => update({ variables })}
                  label="Scenario variables"
                  namePlaceholder="Variable"
                  valuePlaceholder="Value"
                />
              </div>
            )}
            {tab.section === 'data' && <ScenarioDataPanel data={definition.data} onChange={(data) => update({ data })} />}
            {tab.section === 'settings' && (
              <div className="h-full overflow-auto p-4">
                <div className="grid max-w-[560px] gap-4">
                  <div>
                    <label className={labelClass} htmlFor={`scenario-description-${tab.id}`}>
                      Description
                    </label>
                    <textarea
                      id={`scenario-description-${tab.id}`}
                      value={definition.description}
                      rows={3}
                      placeholder="What this scenario checks"
                      onChange={(event) => update({ description: event.target.value })}
                      className="w-full resize-y rounded-md border border-(--c-343a46) bg-(--c-171b24) px-2.5 py-2 text-xs text-(--c-e5e7eb) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className={labelClass} htmlFor={`scenario-iterations-${tab.id}`}>
                        Iterations
                      </label>
                      {definition.data ? (
                        <p id={`scenario-iterations-${tab.id}`} className="py-1 text-xs text-(--c-9ca3af)">
                          One per data row ({definition.data.rows.length}){' '}
                          <button type="button" onClick={() => onChange({ section: 'data' })} className="text-blue-400 hover:underline">
                            Data
                          </button>
                        </p>
                      ) : (
                        <NumberField
                          id={`scenario-iterations-${tab.id}`}
                          value={definition.iterations}
                          onChange={(iterations) => update({ iterations })}
                          min={1}
                          max={MAX_ITERATIONS}
                        />
                      )}
                    </div>
                    <div>
                      <label className={labelClass} htmlFor={`scenario-delay-${tab.id}`}>
                        Delay between requests
                      </label>
                      <NumberField
                        id={`scenario-delay-${tab.id}`}
                        value={definition.delayMs}
                        onChange={(delayMs) => update({ delayMs })}
                        min={0}
                        max={MAX_DELAY_MS}
                        suffix="ms"
                      />
                    </div>
                  </div>
                  <Toggle
                    label="Stop on the first failure"
                    hint="A step fails when it gets no response or one of its checks fails."
                    checked={definition.stopOnFailure}
                    onChange={(stopOnFailure) => update({ stopOnFailure })}
                  />
                  <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
                    Runs are isolated: values saved by steps and scripts are used by the steps after them, but environments and collections
                    are not changed. The last 20 runs are saved.
                  </p>
                </div>
              </div>
            )}
            {tab.section === 'runs' && (
              <SavedRuns
                key={tab.summary ? 'after-run' : 'before-run'}
                viewedId={tab.viewedRun?.id ?? null}
                onLoad={onLoadRuns}
                onShow={onShowRun}
                onClear={onClearRuns}
              />
            )}
          </div>
        </div>

        <ResizeHandle
          orientation="horizontal"
          label="Resize the scenario and its results"
          onResize={(y) => {
            const rect = areaRef.current?.getBoundingClientRect();
            if (rect && rect.height > 0) setSplit(Math.min(0.85, Math.max(0.15, (y - rect.top) / rect.height)));
          }}
          onStep={(delta) => {
            const height = areaRef.current?.getBoundingClientRect().height ?? 600;
            setSplit((value) => Math.min(0.85, Math.max(0.15, value + delta / height)));
          }}
          onReset={() => setSplit(DEFAULT_SPLIT)}
        />

        <div className="relative min-h-0 flex-1 border-t border-(--c-252a33)">
          <ScenarioResults
            results={tab.results}
            summary={tab.summary}
            running={tab.running}
            planned={planned}
            viewedRun={tab.viewedRun}
            runError={tab.runError}
            selectedStepId={tab.selectedStepId}
            onSelectStep={(selectedStepId) => {
              if (definition.steps.some((step) => step.id === selectedStepId)) onChange({ selectedStepId, section: 'steps' });
            }}
            onExport={(format) => {
              if (!tab.summary) return;
              const run: ReportRun = {
                scenario: tab.name.trim() || 'Scenario',
                startedAt: tab.runStartedAt ?? new Date().toISOString(),
                environment: tab.runEnvironment,
                summary: tab.summary,
                results: tab.results,
              };
              if (format === 'junit') downloadText(reportFileName(run, 'xml'), junitReport(run), 'application/xml');
              else downloadText(reportFileName(run, 'html'), htmlReport(run), 'text/html');
            }}
          />
        </div>
      </div>

      {picker && tree && (
        <RequestPickerDialog
          tree={tree}
          single={picker.replace !== null}
          onClose={() => setPicker(null)}
          onPick={(nodeIds) => {
            const replace = picker.replace;
            setPicker(null);
            if (replace) {
              setSteps(definition.steps.map((step) => (step.id === replace && step.kind === 'request' ? { ...step, nodeId: nodeIds[0] } : step)));
            } else {
              addSteps(nodeIds.map((nodeId) => requestStep(nodeId)));
            }
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

interface StepListProps {
  steps: ScenarioStep[];
  selectedId: string | null;
  requestInfo: (nodeId: string) => StepRequestInfo | null;
  connectionName: (id: string) => string | null;
  lastResult: (stepId: string) => { status: number | null; error: string | null; tests: Array<{ passed: boolean }>; skipped?: string | null } | null;
  onSelect: (id: string) => void;
  onChange: (steps: ScenarioStep[]) => void;
  onAddRequests: () => void;
  onAddDelay: () => void;
  onAddQuery: () => void;
  onRemove: (step: ScenarioStep) => void;
  onDuplicate: (step: ScenarioStep) => void;
}

const move = <T,>(items: T[], from: number, to: number) => {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
};

function StepList({
  steps,
  selectedId,
  requestInfo,
  connectionName,
  lastResult,
  onSelect,
  onChange,
  onAddRequests,
  onAddDelay,
  onAddQuery,
  onRemove,
  onDuplicate,
}: StepListProps) {
  const [dragging, setDragging] = useState<number | null>(null);
  /** Index the dragged step would be dropped before (steps.length: at the end). */
  const [dropAt, setDropAt] = useState<number | null>(null);
  const rows = useRef<Array<HTMLLIElement | null>>([]);

  const endDrag = () => {
    setDragging(null);
    setDropAt(null);
  };

  const onDragOver = (event: DragEvent<HTMLLIElement>, index: number) => {
    if (dragging === null) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setDropAt(event.clientY < rect.top + rect.height / 2 ? index : index + 1);
  };

  const onDrop = () => {
    if (dragging !== null && dropAt !== null) {
      const to = dropAt > dragging ? dropAt - 1 : dropAt;
      if (to !== dragging) onChange(move(steps, dragging, to));
    }
    endDrag();
  };

  const onRowKey = (event: KeyboardEvent<HTMLLIElement>, index: number) => {
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const to = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= steps.length) return;
      onChange(move(steps, index, to));
      requestAnimationFrame(() => rows.current[to]?.focus());
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const to = Math.min(steps.length - 1, Math.max(0, index + (event.key === 'ArrowUp' ? -1 : 1)));
      onSelect(steps[to].id);
      rows.current[to]?.focus();
    } else if (event.key === 'Delete') {
      event.preventDefault();
      onRemove(steps[index]);
    }
  };

  return (
    <div className="flex min-h-0 flex-col">
      <ol className="min-h-0 flex-1 overflow-auto py-1" aria-label="Steps" onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && setDropAt(null)}>
        {steps.length === 0 && (
          <li className="px-4 py-8 text-center text-xs leading-relaxed text-(--c-626b7a)">
            Add the saved requests this scenario sends, in order, and database queries that check what they changed.
            <br />
            Each step can add its own checks and pass values to the next ones.
          </li>
        )}
        {steps.map((step, index) => {
          const info = step.kind === 'request' ? requestInfo(step.nodeId) : null;
          const result = lastResult(step.id);
          const failed = result ? result.error !== null || result.tests.some((test) => !test.passed) : false;
          const active = step.id === selectedId;
          const checks =
            step.kind === 'delay' ? 0 : step.tests.filter((row) => row.enabled).length + (step.kind === 'request' && step.requestChecks ? (info?.checks ?? 0) : 0);
          const connection = step.kind === 'query' && step.connectionId ? connectionName(step.connectionId) : null;
          return (
            <li
              key={step.id}
              ref={(element) => {
                rows.current[index] = element;
              }}
              tabIndex={active ? 0 : -1}
              draggable
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', step.id);
                setDragging(index);
              }}
              onDragEnd={endDrag}
              onDragOver={(event) => onDragOver(event, index)}
              onDrop={onDrop}
              onClick={() => onSelect(step.id)}
              onKeyDown={(event) => onRowKey(event, index)}
              aria-selected={active}
              title="Drag or press Alt+↑/↓ to reorder"
              className={`group relative mx-1 flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-blue-500/60 ${
                active ? 'bg-(--c-202530)' : 'hover:bg-(--c-1a1e27)'
              } ${dragging === index ? 'opacity-40' : ''} ${step.enabled ? '' : 'opacity-55'}`}
            >
              {dropAt === index && <span className="pointer-events-none absolute inset-x-1 -top-px h-0.5 rounded bg-blue-500" />}
              {dropAt === steps.length && index === steps.length - 1 && (
                <span className="pointer-events-none absolute inset-x-1 -bottom-px h-0.5 rounded bg-blue-500" />
              )}
              <GripVertical size={12} className="shrink-0 cursor-grab text-(--c-4b5563) opacity-0 group-hover:opacity-100" />
              <span className="w-4 shrink-0 text-right font-mono text-[10.5px] text-(--c-626b7a)">{index + 1}</span>
              <input
                type="checkbox"
                checked={step.enabled}
                aria-label="Run this step"
                onClick={(event) => event.stopPropagation()}
                onChange={(event) => onChange(steps.map((item) => (item.id === step.id ? { ...item, enabled: event.target.checked } : item)))}
                className="shrink-0 accent-blue-500"
              />
              {step.kind === 'delay' ? (
                <>
                  <Timer size={13} className="w-9 shrink-0 text-(--c-737d8d)" />
                  <span className="min-w-0 flex-1 truncate text-(--c-aab1bd)">Wait {formatDuration(step.ms)}</span>
                </>
              ) : step.kind === 'query' ? (
                <>
                  <Database size={13} className="w-9 shrink-0 text-cyan-400" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-(--c-d5d8df)">{step.label || queryTitle(step.query) || 'Database query'}</span>
                    <span className={`block truncate text-[10.5px] ${connection ? 'text-(--c-626b7a)' : 'text-amber-300/80'}`}>
                      {connection ?? (step.connectionId ? 'Deleted connection' : 'Choose a connection')}
                    </span>
                  </span>
                  {checks > 0 && (
                    <span className="shrink-0 rounded bg-(--c-252a33) px-1 font-mono text-[10px] text-(--c-858d9b)" title={`${checks} checks`}>
                      {checks}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span className={`w-9 shrink-0 font-mono text-[10px] font-bold ${info ? METHOD_COLORS[info.method] : 'text-red-400'}`}>
                    {info ? methodShort(info.method) : '???'}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate ${info ? 'text-(--c-d5d8df)' : 'text-red-300'}`}>
                      {step.label || info?.name || 'Deleted request'}
                    </span>
                    <span className="block truncate text-[10.5px] text-(--c-626b7a)">{info ? info.location : 'Choose another request'}</span>
                  </span>
                  {checks > 0 && (
                    <span className="shrink-0 rounded bg-(--c-252a33) px-1 font-mono text-[10px] text-(--c-858d9b)" title={`${checks} checks`}>
                      {checks}
                    </span>
                  )}
                </>
              )}
              {step.kind !== 'delay' && step.condition?.variable.trim() && (
                <span
                  className="shrink-0 rounded bg-violet-500/15 px-1 font-mono text-[10px] text-violet-300"
                  title={`Runs only when ${describeCondition(step.condition)}`}
                >
                  if
                </span>
              )}
              {step.kind !== 'delay' && step.retry.attempts > 1 && (
                <span
                  className="shrink-0 rounded bg-amber-500/15 px-1 font-mono text-[10px] text-amber-300"
                  title={`Tried up to ${step.retry.attempts} times, ${formatDuration(step.retry.intervalMs)} apart`}
                >
                  ×{step.retry.attempts}
                </span>
              )}
              {result && step.kind !== 'delay' && (
                <span
                  title={typeof result.skipped === 'string' ? 'Skipped in the run shown' : failed ? 'Failed in the run shown' : 'Passed in the run shown'}
                  className="shrink-0"
                >
                  {typeof result.skipped === 'string' ? (
                    <span className="block w-3 text-center font-mono text-[11px] leading-none text-(--c-626b7a)">–</span>
                  ) : failed ? (
                    <X size={12} className="text-red-400" />
                  ) : (
                    <Check size={12} className="text-emerald-400" />
                  )}
                </span>
              )}
              <span className="hidden shrink-0 items-center group-hover:flex group-focus-within:flex">
                <button
                  type="button"
                  title="Duplicate"
                  aria-label="Duplicate the step"
                  onClick={(event) => {
                    event.stopPropagation();
                    onDuplicate(step);
                  }}
                  className="rounded p-0.5 text-(--c-626b7a) hover:bg-(--c-2b303b) hover:text-(--c-d5d8df)"
                >
                  <Copy size={12} />
                </button>
                <button
                  type="button"
                  title="Remove"
                  aria-label="Remove the step"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove(step);
                  }}
                  className="rounded p-0.5 text-(--c-626b7a) hover:bg-(--c-2b303b) hover:text-red-400"
                >
                  <Trash2 size={12} />
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      <div className="flex shrink-0 items-center gap-1 border-t border-(--c-252a33) px-2 py-1.5">
        <button
          type="button"
          onClick={onAddRequests}
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-blue-300 hover:bg-blue-500/10"
        >
          <Plus size={12} />
          Add requests
        </button>
        <button
          type="button"
          onClick={onAddDelay}
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-(--c-858d9b) hover:bg-(--c-252a34) hover:text-white"
        >
          <Timer size={12} />
          Add delay
        </button>
        <button
          type="button"
          onClick={onAddQuery}
          title="A query on a database connection, checked like a response"
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-(--c-858d9b) hover:bg-(--c-252a34) hover:text-white"
        >
          <Database size={12} />
          Add query
        </button>
      </div>
    </div>
  );
}

const inputClass =
  'h-8 w-full rounded-md border border-(--c-343a46) bg-(--c-171b24) px-2.5 text-xs text-(--c-e5e7eb) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500';

interface StepDetailProps {
  step: ScenarioStep;
  info: StepRequestInfo | null;
  connections: DatabaseConnections;
  onChange: (step: ScenarioStep) => void;
  onOpenRequest: (nodeId: string) => void;
  onReplace: () => void;
}

function StepDetail({ step, info, connections, onChange, onOpenRequest, onReplace }: StepDetailProps) {
  if (step.kind === 'query') return <QueryStepDetail step={step} connections={connections} onChange={onChange} />;
  if (step.kind === 'delay') {
    return (
      <div className="max-w-[360px] p-4">
        <label className={labelClass} htmlFor={`delay-${step.id}`}>
          Wait before the next step
        </label>
        <NumberField id={`delay-${step.id}`} value={step.ms} onChange={(ms) => onChange({ ...step, ms })} min={0} max={MAX_DELAY_MS} suffix="ms" />
        <p className="mt-2 text-[11px] leading-relaxed text-(--c-626b7a)">
          For example to let a background job finish. The delay between requests in Settings is added to every request step.
        </p>
      </div>
    );
  }
  const request: RequestStep = step;
  return (
    <div>
      <div className="flex items-start gap-3 border-b border-(--c-252a33) px-3 py-2.5">
        {info ? (
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-xs">
              <span className={`font-mono text-[10.5px] font-bold ${METHOD_COLORS[info.method]}`}>{info.method}</span>
              <span className="truncate font-medium text-(--c-e5e7eb)">{info.name}</span>
            </p>
            <p className="mt-0.5 truncate font-mono text-[11px] text-(--c-737d8d)" title={info.url}>
              {info.location} · {info.url || '(no URL)'}
            </p>
          </div>
        ) : (
          <p className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-amber-300">
            <AlertTriangle size={13} className="shrink-0" />
            The request of this step was deleted.
          </p>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {info && (
            <button
              type="button"
              onClick={() => onOpenRequest(request.nodeId)}
              className="flex items-center gap-1 rounded px-2 py-1 text-[11px] text-(--c-858d9b) hover:bg-(--c-252a34) hover:text-white"
            >
              <ExternalLink size={12} />
              Open request
            </button>
          )}
          <button type="button" onClick={onReplace} className="rounded px-2 py-1 text-[11px] text-(--c-858d9b) hover:bg-(--c-252a34) hover:text-white">
            Change…
          </button>
        </div>
      </div>
      <div className="grid gap-3 px-4 pt-3">
        <div className="max-w-[420px]">
          <label className={labelClass} htmlFor={`label-${request.id}`}>
            Step name
          </label>
          <input
            id={`label-${request.id}`}
            value={request.label}
            placeholder={info?.name ?? 'Step name'}
            onChange={(event) => onChange({ ...request, label: event.target.value })}
            className="h-8 w-full rounded-md border border-(--c-343a46) bg-(--c-171b24) px-2.5 text-xs text-(--c-e5e7eb) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500"
          />
        </div>
        <Toggle
          label="Run the request's own checks and saves"
          hint={
            info
              ? `${info.checks} ${info.checks === 1 ? 'check' : 'checks'} and ${info.saves} ${info.saves === 1 ? 'saved value' : 'saved values'} from its Tests tab.`
              : undefined
          }
          checked={request.requestChecks}
          onChange={(requestChecks) => onChange({ ...request, requestChecks })}
        />
      </div>
      <TestsEditor
        tests={request.tests}
        extracts={request.extracts}
        onTests={(tests) => onChange({ ...request, tests })}
        onExtracts={(extracts) => onChange({ ...request, extracts })}
        inCollection={false}
        scenarioStep
      />
      <StepFlowEditor id={request.id} condition={request.condition} retry={request.retry} onChange={(patch) => onChange({ ...request, ...patch })} />
    </div>
  );
}

function QueryStepDetail({ step, connections, onChange }: { step: QueryStep; connections: DatabaseConnections; onChange: (step: QueryStep) => void }) {
  const list = connections.list ?? [];
  const known = list.some((connection) => connection.id === step.connectionId);
  return (
    <div>
      <div className="grid gap-3 px-4 pt-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass} htmlFor={`connection-${step.id}`}>
              Connection
            </label>
            <select
              id={`connection-${step.id}`}
              value={step.connectionId}
              onFocus={() => void connections.reload()}
              onChange={(event) => onChange({ ...step, connectionId: event.target.value })}
              className={`${inputClass} cursor-pointer [&>option]:bg-(--c-171b24)`}
            >
              {!step.connectionId && <option value="">Choose a connection…</option>}
              {step.connectionId && !known && <option value={step.connectionId}>{connections.list ? 'Deleted connection' : 'Loading…'}</option>}
              {list.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.name} · {connection.type}
                </option>
              ))}
            </select>
            {connections.list && list.length === 0 && (
              <p className="mt-1 text-[11px] text-(--c-626b7a)">No database connections yet: add one in the Database Explorer.</p>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor={`label-${step.id}`}>
              Step name
            </label>
            <input
              id={`label-${step.id}`}
              value={step.label}
              placeholder={queryTitle(step.query) || 'Database query'}
              onChange={(event) => onChange({ ...step, label: event.target.value })}
              className={inputClass}
            />
          </div>
        </div>
        <div>
          <label className={labelClass} htmlFor={`query-${step.id}`}>
            Query
          </label>
          <textarea
            id={`query-${step.id}`}
            value={step.query}
            rows={6}
            spellCheck={false}
            placeholder={'SELECT id, status FROM orders WHERE user_id = {{userId}}'}
            onChange={(event) => onChange({ ...step, query: event.target.value })}
            className="w-full resize-y rounded-md border border-(--c-343a46) bg-(--c-171b24) px-2.5 py-2 font-mono text-xs leading-relaxed text-(--c-e5e7eb) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500"
          />
          <p className="mt-1 text-[11px] leading-relaxed text-(--c-626b7a)">
            <span className="font-mono">{'{{variables}}'}</span> are written in as values: numbers as they are, text quoted and escaped (inside{' '}
            <span className="font-mono">{"'…'"}</span> as escaped text), so a value cannot change the query. Changes are committed. Up to 1000 rows are read.
          </p>
        </div>
      </div>
      <TestsEditor
        tests={step.tests}
        extracts={step.extracts}
        onTests={(tests) => onChange({ ...step, tests })}
        onExtracts={(extracts) => onChange({ ...step, extracts })}
        inCollection={false}
        scenarioStep
        query
      />
      <StepFlowEditor id={step.id} condition={step.condition} retry={step.retry} onChange={(patch) => onChange({ ...step, ...patch })} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Saved runs
// ---------------------------------------------------------------------------

function SavedRuns({
  viewedId,
  onLoad,
  onShow,
  onClear,
}: {
  viewedId: string | null;
  onLoad: () => Promise<HttpScenarioRunSummary[]>;
  onShow: (run: HttpScenarioRunSummary) => void;
  onClear: () => Promise<void>;
}) {
  const [runs, setRuns] = useState<HttpScenarioRunSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    onLoad()
      .then((loaded) => live && setRuns(loaded))
      .catch((failure: unknown) => live && setError(failure instanceof Error ? failure.message : 'The runs could not be loaded.'));
    return () => {
      live = false;
    };
    // Loaded once per mount; the parent remounts this after a run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) return <p className="p-4 text-xs text-red-300">{error}</p>;
  if (!runs) {
    return (
      <p className="flex items-center gap-2 p-4 text-xs text-(--c-858d9b)">
        <Loader2 size={13} className="animate-spin" />
        Loading runs…
      </p>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        {runs.length === 0 && <p className="p-6 text-center text-xs text-(--c-626b7a)">Finished runs are saved here (the last 20).</p>}
        <ul>
          {runs.map((run) => {
            const failed = run.failedSteps > 0;
            return (
              <li key={run.id}>
                <button
                  type="button"
                  onClick={() => onShow(run)}
                  className={`flex w-full items-center gap-3 border-b border-(--c-1c2029) px-3 py-1.5 text-left text-xs hover:bg-(--c-171b24) ${
                    viewedId === run.id ? 'bg-(--c-202530)' : ''
                  }`}
                >
                  {failed ? <X size={13} className="shrink-0 text-red-400" /> : <Check size={13} className={`shrink-0 ${run.stopped ? 'text-amber-300' : 'text-emerald-400'}`} />}
                  <span className="w-40 shrink-0 text-(--c-d5d8df)">{new Date(run.startedAt).toLocaleString()}</span>
                  <span className="w-28 shrink-0 truncate text-emerald-300/80">{run.environmentName ?? 'No environment'}</span>
                  <span className={failed ? 'text-red-300' : 'text-(--c-aab1bd)'}>
                    {run.steps - run.failedSteps}/{run.steps} steps
                  </span>
                  {run.checks > 0 && (
                    <span className={run.failedChecks ? 'text-red-300' : 'text-(--c-858d9b)'}>
                      {run.checks - run.failedChecks}/{run.checks} checks
                    </span>
                  )}
                  {run.stopped && <span className="text-amber-300">stopped</span>}
                  <span className="ml-auto font-mono text-(--c-858d9b)">{formatDuration(run.totalMs)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      {runs.length > 0 && (
        <div className="shrink-0 border-t border-(--c-252a33) px-3 py-1.5">
          <button
            type="button"
            onClick={async () => {
              if (!(await confirmDialog({ message: 'Delete the saved runs of this scenario?', confirmLabel: 'Delete', danger: true }))) return;
              await onClear();
              setRuns([]);
            }}
            className="flex items-center gap-1.5 text-[11px] text-(--c-737d8d) hover:text-red-400"
          >
            <Trash2 size={12} />
            Delete saved runs
          </button>
        </div>
      )}
    </div>
  );
}
