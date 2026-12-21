import { useRef, useState, type DragEvent } from 'react';

import { AlertTriangle, RefreshCw, Table2, Trash2, Upload } from '../../../core/icons';
import { MAX_DATA_ROWS, type ScenarioData } from '@tiger-developer-platform/http-engine/scenario-data';

import { DATA_FILE_ACCEPT, MAX_DATA_FILE_BYTES, parseDataFile } from '../lib/scenario-data';

/** Rows shown in the preview. */
const PREVIEW_ROWS = 100;

interface ScenarioDataPanelProps {
  data: ScenarioData | null;
  onChange: (data: ScenarioData | null) => void;
}

/** The data file of a scenario: each row is one iteration. */
export default function ScenarioDataPanel({ data, onChange }: ScenarioDataPanelProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const read = async (file: File) => {
    setError(null);
    if (file.size > MAX_DATA_FILE_BYTES) {
      setError(`The file is larger than ${MAX_DATA_FILE_BYTES / 1024 / 1024} MB.`);
      return;
    }
    try {
      onChange(parseDataFile(file.name, await file.text()));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void read(file);
  };

  const input = (
    <input
      ref={inputRef}
      type="file"
      accept={DATA_FILE_ACCEPT}
      className="hidden"
      onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (file) void read(file);
      }}
    />
  );
  const errorLine = error && (
    <p role="alert" className="flex items-start gap-1.5 text-[11px] text-red-300">
      <AlertTriangle size={12} className="mt-px shrink-0" />
      {error}
    </p>
  );

  if (!data) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        {input}
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex w-full max-w-[460px] flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-6 text-center ${
            dragging ? 'border-blue-500 bg-blue-500/5' : 'border-(--c-343a46)'
          }`}
        >
          <Table2 size={20} className="text-(--c-626b7a)" />
          <p className="text-xs text-(--c-d1d5db)">Run the steps once for each row of a data file</p>
          <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
            A CSV file with column names in its first row, or a JSON array of objects. Each column becomes a{' '}
            <span className="font-mono">{'{{variable}}'}</span> for requests and checks. Up to {MAX_DATA_ROWS} rows.
          </p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="mt-1 flex items-center gap-1.5 rounded-md border border-(--c-343a46) px-2.5 py-1 text-xs text-(--c-d1d5db) hover:bg-(--c-252a34)"
          >
            <Upload size={12} />
            Choose file…
          </button>
          <p className="text-[11px] text-(--c-4b5563)">or drop it here</p>
          {errorLine}
        </div>
      </div>
    );
  }

  const shown = data.rows.slice(0, PREVIEW_ROWS);
  return (
    <div className="flex h-full min-h-0 flex-col" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      {input}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--c-252a33) px-3 py-2">
        <Table2 size={14} className="shrink-0 text-(--c-858d9b)" />
        <span className="min-w-0 truncate text-xs font-medium text-(--c-e5e7eb)" title={data.fileName}>
          {data.fileName}
        </span>
        <span className="text-[11px] text-(--c-737d8d)">
          {data.rows.length} {data.rows.length === 1 ? 'row' : 'rows'} · {data.columns.length} {data.columns.length === 1 ? 'column' : 'columns'}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          title="Read another file (or drop one here)"
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-(--c-e5e7eb)"
        >
          <RefreshCw size={11} />
          Replace…
        </button>
        <button
          type="button"
          onClick={() => {
            setError(null);
            onChange(null);
          }}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-(--c-9ca3af) hover:bg-(--c-252a34) hover:text-red-300"
        >
          <Trash2 size={11} />
          Remove
        </button>
      </div>
      <div className="shrink-0 space-y-1 px-3 py-2">
        <p className="text-[11px] leading-relaxed text-(--c-626b7a)">
          Each row is one iteration. Columns are used as <span className="font-mono">{'{{column}}'}</span> in requests and checks, and in scripts
          through <span className="font-mono">tdp.iterationData.get('column')</span>. They win over scenario variables and over values saved by
          earlier steps. The rows are kept in the scenario: replace the file to update them.
        </p>
        {errorLine}
      </div>
      <div className="min-h-0 flex-1 overflow-auto border-t border-(--c-252a33)">
        <table className="w-max min-w-full border-collapse font-mono text-[11px]">
          <thead className="sticky top-0 bg-(--c-151820)">
            <tr>
              <th className="w-10 border-b border-(--c-252a33) px-2 py-1 text-right font-normal text-(--c-4b5563)">#</th>
              {data.columns.map((column) => (
                <th key={column} className="border-b border-l border-(--c-252a33) px-2 py-1 text-left font-medium text-(--c-9ca3af)">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, index) => (
              <tr key={index} className="hover:bg-(--c-1a1e27)">
                <td className="border-b border-(--c-1c2029) px-2 py-0.5 text-right text-(--c-4b5563)">{index + 1}</td>
                {data.columns.map((column) => (
                  <td key={column} className="max-w-[280px] truncate border-b border-l border-(--c-1c2029) px-2 py-0.5 text-(--c-d1d5db)" title={row[column]}>
                    {row[column]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {data.rows.length > shown.length && (
          <p className="px-3 py-2 text-[11px] text-(--c-626b7a)">
            Showing the first {shown.length} of {data.rows.length} rows.
          </p>
        )}
      </div>
    </div>
  );
}
