import { useEffect, useRef, useState } from 'react';
import type { HttpSendRequest, HttpSendResponse } from '@tiger-developer-platform/contracts';

import Modal, { labelClass, primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { NumberField, Toggle } from '../../../core/components/settingsControls';
import { AlertTriangle, Check, Loader2, Play, Square, X } from '../../../core/icons';
import { formatDuration, type Variables } from '@tiger-developer-platform/http-engine/request';
import { runCollection, type RunDependencies, type RunItem, type RunStep, type RunSummary } from '@tiger-developer-platform/http-engine/runner';
import type { VariableChanges } from '@tiger-developer-platform/http-engine/script';
import { LOG_COLORS, METHOD_COLORS, statusColor } from '../../../core/lib/methodStyle';
import { confirmDialog } from '../../../core/lib/dialogs';

interface RunnerDialogProps {
  /** "Shop API" or "Shop API / Orders". */
  title: string;
  items: RunItem[];
  /** Name of the active environment (null: none selected). */
  environmentName: string | null;
  collectionVariables: Variables;
  environmentVariables: Variables;
  prepare: (item: RunItem, variables: Variables) => Promise<HttpSendRequest>;
  /** Runs an item's pre-request scripts. */
  preRequest: NonNullable<RunDependencies['preRequest']>;
  send: (request: HttpSendRequest, signal: AbortSignal) => Promise<HttpSendResponse>;
  /** Keeps the values the run saved or removed (all of them so far). */
  saveVariables: (values: VariableChanges) => Promise<void>;
  onClose: () => void;
}

const failedStep = (step: RunStep) => step.error !== null || step.tests.some((test) => !test.passed);

/** Runs the requests of a collection or folder in order and shows each result. */
export default function RunnerDialog({
  title,
  items,
  environmentName,
  collectionVariables,
  environmentVariables,
  prepare,
  preRequest,
  send,
  saveVariables,
  onClose,
}: RunnerDialogProps) {
  const [iterations, setIterations] = useState(1);
  const [delayMs, setDelayMs] = useState(0);
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [keepVariables, setKeepVariables] = useState(true);
  const [steps, setSteps] = useState<RunStep[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const listEnd = useRef<HTMLDivElement>(null);

  // A run still going when the dialog closes is stopped.
  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    if (running) listEnd.current?.scrollIntoView({ block: 'nearest' });
  }, [steps.length, running]);

  const savesToEnvironment = items.some((item) => item.request.extracts.some((row) => row.enabled && row.scope === 'environment'));
  const total = items.length * iterations;

  const start = async () => {
    const controller = new AbortController();
    abort.current = controller;
    setSteps([]);
    setSummary(null);
    setExpanded(null);
    setRunning(true);
    try {
      const result = await runCollection(
        items,
        { iterations, delayMs, stopOnFailure, signal: controller.signal },
        {
          collectionVariables,
          environmentVariables,
          prepare,
          preRequest,
          send,
          onStep: (step) => setSteps((previous) => [...previous, step]),
          onVariables: keepVariables ? saveVariables : undefined,
        },
      );
      setSummary(result);
    } finally {
      setRunning(false);
      if (abort.current === controller) abort.current = null;
    }
  };

  const close = async () => {
    if (running && !(await confirmDialog({ message: 'Stop the run and close?', confirmLabel: 'Stop', danger: true }))) return;
    abort.current?.abort();
    onClose();
  };

  return (
    <Modal
      title={`Run ${title}`}
      subtitle={`${items.length} request${items.length === 1 ? '' : 's'}${environmentName ? ` · environment "${environmentName}"` : ' · no environment'}`}
      icon={<Play size={18} />}
      onClose={close}
      widthClass="max-w-[880px]"
      footer={
        <>
          {summary && (
            <span className={`mr-auto text-xs ${summary.failedRequests ? 'text-red-400' : 'text-emerald-400'}`} aria-live="polite">
              {summary.requests} sent · {summary.failedRequests} failed · {summary.checks - summary.failedChecks}/{summary.checks} checks passed
              {summary.stopped ? ' · stopped' : ''} · {formatDuration(summary.totalMs)}
            </span>
          )}
          <button type="button" onClick={close} className={secondaryButtonClass}>
            Close
          </button>
          {running ? (
            <button type="button" onClick={() => abort.current?.abort()} className={`${primaryButtonClass} flex items-center gap-1.5`}>
              <Square size={12} />
              Stop
            </button>
          ) : (
            <button type="button" disabled={items.length === 0} onClick={() => void start()} className={`${primaryButtonClass} flex items-center gap-1.5`}>
              <Play size={12} />
              {summary ? 'Run again' : 'Run'}
            </button>
          )}
        </>
      }
    >
      <div className="flex h-[min(520px,66vh)]">
        <div className="w-60 shrink-0 space-y-3 overflow-auto border-r border-(--c-2b303b) bg-(--c-171b24) p-4">
          <div>
            <label className={labelClass} htmlFor="runner-iterations">
              Iterations
            </label>
            <NumberField id="runner-iterations" value={iterations} onChange={setIterations} min={1} max={1000} />
          </div>
          <div>
            <label className={labelClass} htmlFor="runner-delay">
              Delay between requests
            </label>
            <NumberField id="runner-delay" value={delayMs} onChange={setDelayMs} min={0} max={60000} suffix="ms" />
          </div>
          <Toggle label="Stop on the first failure" checked={stopOnFailure} onChange={setStopOnFailure} />
          <Toggle
            label="Keep saved variables"
            hint="Values saved by the requests stay in the environment or collection after the run."
            checked={keepVariables}
            onChange={setKeepVariables}
          />
          {savesToEnvironment && !environmentName && (
            <p className="flex gap-1.5 text-[11px] leading-relaxed text-amber-300">
              <AlertTriangle size={12} className="mt-0.5 shrink-0" />
              No environment is selected: values saved to the environment are used during the run but not kept.
            </p>
          )}
          <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
            Requests run one after another in the collection order. A request fails when it gets no response or a check fails.
          </p>
        </div>

        <div className="min-w-0 flex-1 overflow-auto">
          {steps.length === 0 && !running ? (
            <ol className="p-3 text-xs" aria-label="Requests to run">
              {items.map((item) => (
                <li key={item.node.id} className="flex items-center gap-2 px-2 py-1 text-(--c-aab1bd)">
                  <span className={`w-12 shrink-0 font-mono text-[10.5px] font-semibold ${METHOD_COLORS[item.request.method]}`}>{item.request.method}</span>
                  <span className="truncate">
                    {item.folder && <span className="text-(--c-626b7a)">{item.folder} / </span>}
                    {item.node.name}
                  </span>
                </li>
              ))}
              {items.length === 0 && <li className="px-2 py-1 text-(--c-626b7a)">There are no requests to run.</li>}
            </ol>
          ) : (
            <ol className="p-2 text-xs" aria-label="Run results">
              {steps.map((step) => {
                const failed = failedStep(step);
                const passed = step.tests.filter((test) => test.passed).length;
                const open = expanded === step.key;
                return (
                  <li key={step.key} className="rounded hover:bg-(--c-171b24)">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setExpanded(open ? null : step.key)}
                      className="flex w-full items-center gap-2 px-2 py-1.5 text-left"
                    >
                      {failed ? <X size={13} className="shrink-0 text-red-400" aria-label="Failed" /> : <Check size={13} className="shrink-0 text-emerald-400" aria-label="Passed" />}
                      <span className={`w-12 shrink-0 font-mono text-[10.5px] font-semibold ${METHOD_COLORS[step.method]}`}>{step.method}</span>
                      <span className="min-w-0 flex-1 truncate text-(--c-d5d8df)">
                        {step.folder && <span className="text-(--c-626b7a)">{step.folder} / </span>}
                        {step.name}
                        {iterations > 1 && <span className="text-(--c-626b7a)"> · #{step.iteration}</span>}
                      </span>
                      {step.tests.length > 0 && (
                        <span className={passed === step.tests.length ? 'text-emerald-400' : 'text-red-400'}>
                          {passed}/{step.tests.length}
                        </span>
                      )}
                      <span className={`w-10 text-right font-semibold ${step.status === null ? 'text-red-400' : statusColor(step.status)}`}>
                        {step.status ?? 'ERR'}
                      </span>
                      <span className="w-14 text-right text-(--c-858d9b)">{step.totalMs === null ? '' : formatDuration(step.totalMs)}</span>
                    </button>
                    {open && (
                      <div className="space-y-1 px-9 pb-2">
                        {step.error && <p className="break-words font-mono text-[11px] text-red-300">{step.error}</p>}
                        {step.tests.map((test) => (
                          <p key={test.id} className={`font-mono text-[11px] ${test.passed ? 'text-(--c-aab1bd)' : 'text-red-300'}`}>
                            {test.passed ? '✓' : '✗'} {test.label}
                            {!test.passed && ` (${test.message ?? `got ${test.actual ?? 'nothing'}`})`}
                          </p>
                        ))}
                        {step.extracts.map((extract) => (
                          <p key={extract.id} className="font-mono text-[11px] text-(--c-858d9b)">
                            {`{{${extract.variable}}}`} {extract.value === null ? `not saved: ${extract.message}` : `= ${extract.value.slice(0, 120)}`}
                          </p>
                        ))}
                        {step.logs.map((log, index) => (
                          <p key={`log-${index}`} className={`whitespace-pre-wrap break-words font-mono text-[11px] ${LOG_COLORS[log.level]}`}>
                            <span className="text-(--c-626b7a)">{log.source} › </span>
                            {log.text}
                          </p>
                        ))}
                        {!step.error && step.tests.length === 0 && step.extracts.length === 0 && step.logs.length === 0 && (
                          <p className="text-[11px] text-(--c-626b7a)">No checks; add them in the request's Tests tab.</p>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
              {running && (
                <li className="flex items-center gap-2 px-2 py-1.5 text-(--c-858d9b)">
                  <Loader2 size={13} className="animate-spin text-blue-400" />
                  Running {Math.min(steps.length + 1, total)} of {total}…
                </li>
              )}
              <div ref={listEnd} />
            </ol>
          )}
        </div>
      </div>
    </Modal>
  );
}
