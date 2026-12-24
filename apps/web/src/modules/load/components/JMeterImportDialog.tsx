import { convertJMeter, type JMeterGroup, type JMeterImport, type JMeterPlan } from '@tiger-developer-platform/http-engine/jmeter';
import { peakUsers, profileSeconds } from '@tiger-developer-platform/http-engine/load';
import { useRef, useState } from 'react';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { AlertTriangle, Check, Upload } from '../../../core/icons';
import { formatSeconds } from '../lib/format';

interface JMeterImportDialogProps {
  /** Creates a collection, scenario and load test for each; resolves to how many were created before one failed. */
  onImport: (groups: JMeterImport[]) => Promise<number>;
  onClose: () => void;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

function summary(imported: JMeterImport): string {
  const requests = imported.requests.length;
  const users = peakUsers(imported.config.profile);
  return `${requests} ${requests === 1 ? 'request' : 'requests'}, up to ${users} ${users === 1 ? 'user' : 'users'} for ${formatSeconds(profileSeconds(imported.config.profile))}${
    imported.variables.length ? `, ${imported.variables.length} ${imported.variables.length === 1 ? 'variable' : 'variables'}` : ''
  }.`;
}

/** A thread group with what it becomes. */
function GroupRow({ group, alone, checked, disabled, onToggle }: { group: JMeterGroup; alone: boolean; checked: boolean; disabled: boolean; onToggle: () => void }) {
  const { imported } = group;
  const converted = imported?.scripts.filter((script) => script.problem === null) ?? [];
  return (
    <div className="space-y-1.5 rounded-md bg-(--c-171b24) px-3 py-2.5 text-xs">
      <label className={`flex items-start gap-2 ${imported ? 'text-(--c-d5d8df)' : 'text-(--c-626b7a)'}`}>
        {!alone && <input type="checkbox" checked={checked} disabled={!imported || disabled} onChange={onToggle} className="mt-0.5 shrink-0" />}
        <span className="min-w-0">
          <span className="font-medium">{imported?.name ?? group.name}</span>
          {!group.enabled && ' (disabled in JMeter)'}: {imported ? summary(imported) : group.problem}
        </span>
      </label>
      {imported && (
        <details open={alone} className="text-(--c-9ca3af)">
          <summary className="cursor-pointer text-(--c-737d8d)">Requests</summary>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5">
            {imported.requests.slice(0, 12).map((item, index) => (
              <li key={index} className="truncate">
                <span className="font-mono text-[11px] text-(--c-737d8d)">{String(item.request?.method ?? 'GET')}</span> {item.name}
              </li>
            ))}
            {imported.requests.length > 12 && <li className="list-none text-(--c-626b7a)">and {imported.requests.length - 12} more</li>}
          </ol>
        </details>
      )}
      {converted.length > 0 && (
        <details className="text-(--c-9ca3af)">
          <summary className="cursor-pointer text-(--c-737d8d)">
            <Check size={12} className="mr-1 inline text-emerald-400" />
            {converted.length} {converted.length === 1 ? 'script' : 'scripts'} converted to JavaScript: review before you run
          </summary>
          {converted.slice(0, 20).map((script, index) => (
            <div key={index} className="mt-1.5">
              <p>
                {script.name} <span className="text-(--c-626b7a)">→ pre-request script of the {script.place}</span>
              </p>
              <pre className="mt-0.5 max-h-48 overflow-auto rounded border border-(--c-343a46) p-2 font-mono text-[11px]">{script.code}</pre>
            </div>
          ))}
          {converted.length > 20 && <p className="mt-1 text-(--c-626b7a)">and {converted.length - 20} more</p>}
        </details>
      )}
      {(checked || alone) &&
        imported?.notices.map((notice) => (
          <p key={notice} className="flex items-start gap-1.5 text-amber-300">
            <AlertTriangle size={12} className="mt-0.5 shrink-0" />
            {notice}
          </p>
        ))}
    </div>
  );
}

/** Reads a JMeter test plan and shows what its thread groups become before anything is created. */
export default function JMeterImportDialog({ onImport, onClose }: JMeterImportDialogProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [plan, setPlan] = useState<JMeterPlan | null>(null);
  /** Positions of the chosen thread groups. */
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const importable = plan?.groups.flatMap((group, index) => (group.imported ? [index] : [])) ?? [];
  const chosen = importable.filter((index) => selected.has(index));

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setPlan(null);
    if (file.size > MAX_FILE_BYTES) {
      setError('The file is larger than 20 MB.');
      return;
    }
    try {
      const converted = convertJMeter(await file.text());
      const usable = converted.groups.flatMap((group, index) => (group.imported ? [{ group, index }] : []));
      // Groups that are disabled in JMeter are left for the user to choose.
      setSelected(new Set(usable.filter(({ group }) => group.enabled || usable.length === 1).map(({ index }) => index)));
      setPlan(converted);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const submit = async () => {
    const groups = chosen.flatMap((index) => plan?.groups[index].imported ?? []);
    if (!groups.length) return;
    setBusy(true);
    const done = await onImport(groups);
    setBusy(false);
    if (done === groups.length) onClose();
    // What was created is not created again on the next try.
    else setSelected(new Set(chosen.slice(done)));
  };

  return (
    <Modal
      title="Import JMeter Test Plan"
      subtitle="Creates a collection, a scenario and a load test for each thread group you choose"
      icon={<Upload size={18} />}
      onClose={onClose}
      widthClass="max-w-[620px]"
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
          <button type="button" disabled={!chosen.length || busy} onClick={() => void submit()} className={primaryButtonClass}>
            {chosen.length > 1 ? `Import ${chosen.length} Groups` : 'Import'}
          </button>
        </>
      }
    >
      <div className="space-y-3 p-5">
        <div
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void readFile(event.dataTransfer.files[0]);
          }}
          className={`flex items-center gap-3 rounded-md border border-dashed px-4 py-3 text-xs ${dragging ? 'border-blue-500 bg-blue-500/10' : 'border-(--c-343a46)'}`}
        >
          <button
            type="button"
            autoFocus
            onClick={() => fileInput.current?.click()}
            className="shrink-0 rounded-md border border-(--c-343a46) px-3 py-1.5 text-(--c-d5d8df) hover:bg-(--c-252a34)"
          >
            Choose file…
          </button>
          <span className="min-w-0 truncate text-(--c-737d8d)">{fileName ?? 'or drop a JMeter test plan (.jmx) here'}</span>
          <input
            ref={fileInput}
            type="file"
            accept=".jmx,.xml,application/xml,text/xml"
            className="hidden"
            onChange={(event) => {
              void readFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </div>

        {error && <p className="text-xs text-red-300">{error}</p>}
        {plan && plan.groups.length > 1 && (
          <div className="flex items-center gap-2 text-xs text-(--c-9ca3af)">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-medium text-(--c-d5d8df)">{plan.name}</span>: {chosen.length} of {importable.length} thread groups selected
            </span>
            <button type="button" disabled={busy} onClick={() => setSelected(new Set(chosen.length === importable.length ? [] : importable))} className="shrink-0 text-blue-400 hover:underline">
              {chosen.length === importable.length ? 'Select none' : 'Select all'}
            </button>
          </div>
        )}
        {plan?.groups.map((group, index) => (
          <GroupRow
            key={index}
            group={group}
            alone={plan.groups.length === 1}
            checked={selected.has(index)}
            disabled={busy}
            onToggle={() => {
              const next = new Set(selected);
              if (!next.delete(index)) next.add(index);
              setSelected(next);
            }}
          />
        ))}
        <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
          HTTP requests with their headers, bodies, response assertions, JSON extractors and timers are converted, and pre-processor scripts
          (Groovy, BeanShell, JavaScript) become pre-request scripts; thread group users, ramp-up and duration become the load profile. Other
          elements are listed above when the file has them.
        </p>
      </div>
    </Modal>
  );
}
