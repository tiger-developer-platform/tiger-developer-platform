import { convertJMeter, type JMeterImport } from '@tiger-developer-platform/http-engine/jmeter';
import { peakUsers, profileSeconds } from '@tiger-developer-platform/http-engine/load';
import { useRef, useState } from 'react';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { AlertTriangle, Upload } from '../../../core/icons';
import { formatSeconds } from '../lib/format';

interface JMeterImportDialogProps {
  /** Creates the collection, scenario and load test; resolves to false when it failed (the dialog stays open). */
  onImport: (imported: JMeterImport) => Promise<boolean>;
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

/** Reads a JMeter test plan and shows what it becomes before anything is created. */
export default function JMeterImportDialog({ onImport, onClose }: JMeterImportDialogProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [imported, setImported] = useState<JMeterImport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setImported(null);
    if (file.size > MAX_FILE_BYTES) {
      setError('The file is larger than 20 MB.');
      return;
    }
    try {
      setImported(convertJMeter(await file.text()));
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  const submit = async () => {
    if (!imported) return;
    setBusy(true);
    const done = await onImport(imported);
    setBusy(false);
    if (done) onClose();
  };

  return (
    <Modal
      title="Import JMeter Test Plan"
      subtitle="Creates a collection with its HTTP requests, a scenario that sends them and a load test"
      icon={<Upload size={18} />}
      onClose={onClose}
      widthClass="max-w-[620px]"
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
          <button type="button" disabled={!imported || busy} onClick={() => void submit()} className={primaryButtonClass}>
            Import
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
        {imported && (
          <div className="space-y-1.5 rounded-md bg-(--c-171b24) px-3 py-2.5 text-xs">
            <p className="text-(--c-d5d8df)">
              <span className="font-medium">{imported.name}</span>: {summary(imported)}
            </p>
            <ol className="list-decimal space-y-0.5 pl-5 text-(--c-9ca3af)">
              {imported.requests.slice(0, 12).map((item, index) => (
                <li key={index} className="truncate">
                  <span className="font-mono text-[11px] text-(--c-737d8d)">{String(item.request?.method ?? 'GET')}</span> {item.name}
                </li>
              ))}
              {imported.requests.length > 12 && <li className="list-none text-(--c-626b7a)">and {imported.requests.length - 12} more</li>}
            </ol>
            {imported.notices.map((notice) => (
              <p key={notice} className="flex items-start gap-1.5 text-amber-300">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                {notice}
              </p>
            ))}
          </div>
        )}
        <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
          HTTP requests with their headers, bodies, response assertions, JSON extractors and timers are converted; thread group users,
          ramp-up and duration become the load profile. Other elements are listed above when the file has them.
        </p>
      </div>
    </Modal>
  );
}
