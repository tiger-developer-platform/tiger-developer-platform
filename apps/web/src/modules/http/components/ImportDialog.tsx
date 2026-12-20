import { useMemo, useRef, useState } from 'react';

import Modal, { primaryButtonClass, secondaryButtonClass } from '../../../core/components/Modal';
import { AlertTriangle, Upload } from '../../../core/icons';
import { isCurlCommand, parseCurl, type CurlImport } from '../lib/curl';
import { parsePostman, type PostmanImport } from '../lib/postman';
import { isNativeFile, parseNative, type NativeImport } from '../lib/transfer';

export type ParsedImport = ({ kind: 'curl' } & CurlImport) | PostmanImport | NativeImport;

interface ImportDialogProps {
  /** Imports what was read; resolves to false when it failed (the dialog stays open). */
  onImport: (parsed: ParsedImport) => Promise<boolean>;
  onClose: () => void;
}

const MAX_FILE_BYTES = 50 * 1024 * 1024;

/** Reads pasted or chosen text: our own file, a Postman collection or environment, or a cURL command. */
function parse(text: string): { parsed: ParsedImport | null; error: string | null } {
  const trimmed = text.trim();
  if (!trimmed) return { parsed: null, error: null };
  try {
    if (isCurlCommand(trimmed)) return { parsed: { kind: 'curl', ...parseCurl(trimmed) }, error: null };
    if (trimmed.startsWith('{')) {
      let data: unknown;
      try {
        data = JSON.parse(trimmed);
      } catch {
        return { parsed: null, error: 'The text is not valid JSON.' };
      }
      return { parsed: isNativeFile(data) ? parseNative(data) : parsePostman(trimmed), error: null };
    }
    return { parsed: null, error: 'Choose an exported file, or paste a cURL command or a Postman collection or environment (JSON).' };
  } catch (failure) {
    return { parsed: null, error: failure instanceof Error ? failure.message : String(failure) };
  }
}

function summary(parsed: ParsedImport): string {
  switch (parsed.kind) {
    case 'native': {
      const parts = [
        parsed.collections.length ? `${parsed.collections.length} collection(s) with ${parsed.requests} request(s) in ${parsed.folders} folder(s)` : '',
        parsed.environments.length ? `${parsed.environments.length} environment(s)` : '',
      ].filter(Boolean);
      const names = [...parsed.collections, ...parsed.environments].map((item) => `"${item.name}"`).slice(0, 4);
      return `Tiger Developer Platform file: ${parts.join(' and ')}${names.length ? ` (${names.join(', ')}${parsed.collections.length + parsed.environments.length > 4 ? ', …' : ''})` : ''}.`;
    }
    case 'curl':
      return `cURL command: ${parsed.request.method} ${parsed.request.url}. It opens in a new tab.`;
    case 'environment':
      return `Postman environment "${parsed.name}" with ${parsed.variables.length} variable(s).`;
    case 'collection': {
      const variables = parsed.variables.length
        ? ` Its ${parsed.variables.length} variable(s) become the environment "${parsed.name}".`
        : '';
      return `Postman collection "${parsed.name}": ${parsed.requests} request(s) in ${parsed.folders} folder(s).${variables}`;
    }
  }
}

/** Imports our own export file, a Postman collection or environment, or a cURL command. */
export default function ImportDialog({ onImport, onClose }: ImportDialogProps) {
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const { parsed, error } = useMemo(() => parse(text), [text]);

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setFileError('The file is larger than 50 MB.');
      return;
    }
    setFileError(null);
    setFileName(file.name);
    setText(await file.text());
  };

  const submit = async () => {
    if (!parsed) return;
    setBusy(true);
    const done = await onImport(parsed);
    setBusy(false);
    if (done) onClose();
  };

  return (
    <Modal
      title="Import"
      subtitle="Tiger Developer Platform exports, Postman collections and environments, cURL commands"
      icon={<Upload size={18} />}
      onClose={onClose}
      widthClass="max-w-[620px]"
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButtonClass}>
            Cancel
          </button>
          <button type="button" disabled={!parsed || busy} onClick={() => void submit()} className={primaryButtonClass}>
            {parsed?.kind === 'curl' ? 'Open' : 'Import'}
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
          className={`flex items-center gap-3 rounded-md border border-dashed px-4 py-3 text-xs ${
            dragging ? 'border-blue-500 bg-blue-500/10' : 'border-(--c-343a46)'
          }`}
        >
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="shrink-0 rounded-md border border-(--c-343a46) px-3 py-1.5 text-(--c-d5d8df) hover:bg-(--c-252a34)"
          >
            Choose file…
          </button>
          <span className="min-w-0 truncate text-(--c-737d8d)">
            {fileName ?? 'or drop an export file (.json) here'}
          </span>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(event) => {
              void readFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
        </div>

        <textarea
          value={text}
          autoFocus
          spellCheck={false}
          aria-label="Export file contents, cURL command or Postman JSON"
          placeholder={"Or paste here, for example:\ncurl https://api.example.com/users -H 'Accept: application/json'"}
          onChange={(event) => {
            setText(event.target.value);
            setFileName(null);
          }}
          className="h-48 w-full resize-none rounded-md border border-(--c-343a46) bg-(--c-111318) p-3 font-mono text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563) focus:border-blue-500"
        />

        {(fileError || error) && <p className="text-xs text-red-300">{fileError ?? error}</p>}
        {parsed && (
          <div className="space-y-1.5 rounded-md bg-(--c-171b24) px-3 py-2.5 text-xs">
            <p className="text-(--c-d5d8df)">{summary(parsed)}</p>
            {parsed.warnings.map((warning) => (
              <p key={warning} className="flex items-start gap-1.5 text-amber-300">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                {warning}
              </p>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
