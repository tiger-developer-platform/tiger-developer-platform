import { convertJMeter, type JMeterGroup, type JMeterImport, type JMeterPlan } from '@tiger-developer-platform/http-engine/jmeter';
import { peakUsers, profileSeconds } from '@tiger-developer-platform/http-engine/load';
import { joinDataSets, MAX_DATA_ROWS, parseDataSet, type DataSetConfig, type ScenarioData } from '@tiger-developer-platform/http-engine/scenario-data';
import { useRef, useState } from 'react';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { AlertTriangle, Check, Upload } from '../../../core/icons';
import { decodeText } from '../../../core/lib/textFile';
import { formatSeconds } from '../lib/format';

/** A chosen data file, read as a data set describes it. */
interface DataFile {
  name: string;
  bytes: ArrayBuffer;
}

/** A thread group to import with the rows of its data sets. */
export interface JMeterChoice {
  imported: JMeterImport;
  data: ScenarioData | null;
}

interface JMeterImportDialogProps {
  /** Creates a collection, scenario and load test for each; resolves to how many were created before one failed. */
  onImport: (groups: JMeterChoice[]) => Promise<number>;
  onClose: () => void;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** Reads the chosen file of a data set (null: none was chosen). */
function readDataSet(config: DataSetConfig, files: ReadonlyMap<string, DataFile>): { file: string; data: ScenarioData; total: number } | { file: string; problem: string } | null {
  const file = files.get(config.fileName.toLowerCase());
  if (!file) return null;
  try {
    return { file: file.name, ...parseDataSet(config, file.name, decodeText(new Uint8Array(file.bytes)).text) };
  } catch (failure) {
    return { file: file.name, problem: failure instanceof Error ? failure.message : String(failure) };
  }
}

/** The rows a group's scenario runs with. */
function dataOf(imported: JMeterImport, files: ReadonlyMap<string, DataFile>): ScenarioData | null {
  return joinDataSets(
    imported.dataSets.flatMap((config) => {
      const read = readDataSet(config, files);
      return read && 'data' in read ? [{ data: read.data, recycle: config.recycle }] : [];
    }),
  );
}

/** A CSV file the plan reads, to be chosen: it is not part of the plan. */
function DataSetRow({ config, files, disabled, onChoose }: { config: DataSetConfig; files: ReadonlyMap<string, DataFile>; disabled: boolean; onChoose: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const read = readDataSet(config, files);
  const ready = read !== null && 'data' in read;
  return (
    <div className="flex items-start gap-2 text-(--c-9ca3af)">
      <span className={`min-w-0 flex-1 ${ready ? '' : 'text-amber-300'}`}>
        {ready ? <Check size={12} className="mr-1 inline text-emerald-400" /> : <AlertTriangle size={12} className="mr-1 inline" />}
        {ready ? (
          <>
            {config.name}: {read.data.rows.length} {read.data.rows.length === 1 ? 'row' : 'rows'} of {read.file} ({read.data.columns.join(', ')})
            {read.total > MAX_DATA_ROWS && <span className="text-amber-300"> The file has {read.total} rows: only the first {MAX_DATA_ROWS} are used.</span>}
          </>
        ) : read ? (
          `${config.name}: ${read.file} could not be read. ${(read as { problem: string }).problem}`
        ) : (
          `${config.name} reads ${config.fileName}${config.columns ? ` (${config.columns.filter(Boolean).join(', ')})` : ''}. Choose that file, or its variables stay empty.`
        )}
      </span>
      <button type="button" disabled={disabled} onClick={() => input.current?.click()} aria-label={`Choose the file of ${config.name}`} className="shrink-0 text-blue-400 hover:underline">
        {ready ? 'Change…' : 'Choose file…'}
      </button>
      <input
        ref={input}
        type="file"
        accept=".csv,.tsv,.txt,text/csv,text/plain"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onChoose(file);
        }}
      />
    </div>
  );
}

function summary(imported: JMeterImport): string {
  const requests = imported.requests.length;
  const users = peakUsers(imported.config.profile);
  return `${requests} ${requests === 1 ? 'request' : 'requests'}, up to ${users} ${users === 1 ? 'user' : 'users'} for ${formatSeconds(profileSeconds(imported.config.profile))}${
    imported.variables.length ? `, ${imported.variables.length} ${imported.variables.length === 1 ? 'variable' : 'variables'}` : ''
  }.`;
}

/** A thread group with what it becomes. */
interface GroupRowProps {
  group: JMeterGroup;
  alone: boolean;
  checked: boolean;
  disabled: boolean;
  files: ReadonlyMap<string, DataFile>;
  onToggle: () => void;
  onDataFile: (config: DataSetConfig, file: File) => void;
}

function GroupRow({ group, alone, checked, disabled, files, onToggle, onDataFile }: GroupRowProps) {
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
        imported?.dataSets.map((config, index) => <DataSetRow key={index} config={config} files={files} disabled={disabled} onChoose={(file) => onDataFile(config, file)} />)}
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
  /** Data files by the (lower case) name the plan has for them. */
  const [dataFiles, setDataFiles] = useState<ReadonlyMap<string, DataFile>>(new Map());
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

  const addDataFile = async (name: string, file: File) => {
    if (file.size > MAX_FILE_BYTES) {
      setError(`${file.name} is larger than 20 MB.`);
      return;
    }
    const bytes = await file.arrayBuffer();
    setError(null);
    setDataFiles((files) => new Map(files).set(name.toLowerCase(), { name: file.name, bytes }));
  };

  /** A test plan, and the data files chosen or dropped with it. */
  const readFiles = async (files: File[]) => {
    const isPlan = (file: File) => /\.(jmx|xml)$/i.test(file.name);
    const planFile = files.find(isPlan) ?? (plan ? undefined : files[0]);
    if (planFile) await readFile(planFile);
    for (const file of files) if (file !== planFile && !isPlan(file)) await addDataFile(file.name, file);
  };

  const submit = async () => {
    const groups = chosen.flatMap((index): JMeterChoice[] => {
      const imported = plan?.groups[index].imported;
      return imported ? [{ imported, data: dataOf(imported, dataFiles) }] : [];
    });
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
            void readFiles([...event.dataTransfer.files]);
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
          <span className="min-w-0 truncate text-(--c-737d8d)">{fileName ?? 'or drop a JMeter test plan (.jmx) here, with its CSV files'}</span>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept=".jmx,.xml,.csv,.tsv,.txt,application/xml,text/xml,text/csv"
            className="hidden"
            onChange={(event) => {
              void readFiles([...(event.target.files ?? [])]);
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
            files={dataFiles}
            onDataFile={(config, file) => void addDataFile(config.fileName, file)}
            onToggle={() => {
              const next = new Set(selected);
              if (!next.delete(index)) next.add(index);
              setSelected(next);
            }}
          />
        ))}
        <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
          HTTP requests with their headers, bodies, response assertions, JSON, regular expression and boundary
          extractors, CSV data sets and timers are converted, and pre-processor scripts
          (Groovy, BeanShell, JavaScript) become pre-request scripts; thread group users, ramp-up and duration become the load profile. Other
          elements are listed above when the file has them.
        </p>
      </div>
    </Modal>
  );
}
