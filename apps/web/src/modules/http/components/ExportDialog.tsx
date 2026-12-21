import { useMemo, useState } from 'react';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { Segmented, Toggle } from '../../../core/components/settingsControls';
import { AlertTriangle, Download } from '../../../core/icons';
import { readStorage, writeStorage } from '../../../core/lib/storage';
import { downloadText } from '../../../core/lib/download.ts';
import { exportFile, postmanSupports, type ExportFormat, type ExportTarget } from '../lib/transfer.ts';

interface ExportDialogProps {
  target: ExportTarget;
  onClose: () => void;
}

const FORMAT_KEY = 'tiger.http.exportFormat';

const FORMAT_HINTS: Record<ExportFormat, string> = {
  native: 'Keeps everything (checks, GraphQL, settings and auth) for importing into Tiger Developer Platform.',
  postman: 'For sharing with Postman and the tools that read its files. What Postman has no place for is listed below.',
};

function subjectOf(target: ExportTarget): string {
  switch (target.kind) {
    case 'collection':
      return `the collection "${target.collection.name}"`;
    case 'folder':
      return `the folder "${target.folder.name}"`;
    case 'environment':
      return `the environment "${target.environment.name}"`;
    case 'all':
      return `${target.collections.length} collection(s) and ${target.environments.length} environment(s)`;
  }
}

/** Exports collections, a folder or environments in the app's own format or as a Postman file. */
export default function ExportDialog({ target, onClose }: ExportDialogProps) {
  const postman = postmanSupports(target);
  const [chosen, setChosen] = useState<ExportFormat>(() => readStorage<ExportFormat>(FORMAT_KEY, 'native'));
  const format: ExportFormat = postman ? chosen : 'native';
  const [includeSecrets, setIncludeSecrets] = useState(false);
  // Secrets exist when including them changes the file (the export time aside).
  const hasSecrets = useMemo(() => {
    const strip = (json: string) => json.replace(/"(exportedAt|secretsIncluded)": [^,\n]+/g, '');
    return strip(exportFile(target, 'native', { includeSecrets: true }).json) !== strip(exportFile(target, 'native', { includeSecrets: false }).json);
  }, [target]);
  // With no secrets, nothing is left out (and the file says so, so its import does not warn).
  const result = useMemo(
    () => exportFile(target, format, { includeSecrets: includeSecrets || !hasSecrets }),
    [target, format, includeSecrets, hasSecrets],
  );

  return (
    <Modal
      title="Export"
      subtitle={`Saves ${subjectOf(target)} to a file`}
      icon={<Download size={18} />}
      onClose={onClose}
      widthClass="max-w-[500px]"
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              writeStorage(FORMAT_KEY, format);
              downloadText(result.fileName, result.json);
              onClose();
            }}
            className={primaryButtonClass}
          >
            Export
          </button>
        </>
      }
    >
      <div className="space-y-4 p-5">
        {postman ? (
          <div>
            <Segmented
              label="Format"
              value={format}
              onChange={setChosen}
              options={[
                ['native', 'Tiger Developer Platform'],
                ['postman', 'Postman v2.1'],
              ]}
            />
            <p className="mt-2 text-xs text-(--c-737d8d)">{FORMAT_HINTS[format]}</p>
          </div>
        ) : (
          <p className="text-xs text-(--c-737d8d)">
            Saved in the app&rsquo;s own format, which keeps everything. A Postman file holds one collection or environment.
          </p>
        )}

        <p className="truncate rounded-md bg-(--c-171b24) px-3 py-2 font-mono text-xs text-(--c-aab1bd)">{result.fileName}</p>

        {hasSecrets ? (
          <Toggle
            label="Include secret values"
            hint="Secret variables, tokens, passwords, API keys and client secrets. Off: they are exported empty, and {{variable}} references are kept."
            checked={includeSecrets}
            onChange={setIncludeSecrets}
          />
        ) : (
          <p className="text-xs text-(--c-626b7a)">There are no secret values to leave out.</p>
        )}
        {includeSecrets && (
          <p className="flex items-start gap-2 text-xs text-amber-300">
            <AlertTriangle size={14} className="mt-px shrink-0" />
            The file will hold the secrets in plain text. Share it only where secrets may go.
          </p>
        )}
        {result.warnings.length > 0 && (
          <ul className="space-y-1 rounded-md border border-(--c-2b303b) bg-(--c-171b24) p-3 text-xs text-(--c-9ca3af)">
            {result.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
