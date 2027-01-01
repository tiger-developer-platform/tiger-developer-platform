import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectionProfile, ProgramCallResponse, ProgramDefinition } from '@tiger-developer-platform/contracts';

import { errorMessage } from '../../../core/api/client';
import CodeEditor from '../../../core/components/CodeEditor';
import { ChevronDown, ChevronRight, Cpu, FolderOpen, Loader2, Play, Square } from '../../../core/icons';
import { confirmDialog } from '../../../core/lib/dialogs';
import { connectionSafety } from '../../../core/lib/environments';
import { readTextFile } from '../../../core/lib/textFile';
import { connectionsApi } from '../api/connections';
import { libraryNames } from '../lib/programCall';
import { newId, type ProgramTab } from '../tabs';
import ProgramFields from './ProgramFields';
import ProgramResult from './ProgramResult';
import RunningTime from './RunningTime';

interface ProgramCallViewProps {
  tab: ProgramTab;
  connection: ConnectionProfile | undefined;
  onChange: (patch: Partial<ProgramTab>) => void;
}

type Parsed = { pcml: string; programs: ProgramDefinition[]; error: string | null };

const PARSE_DELAY_MS = 400;
const DEFAULT_TIMEOUT = 60;

const input =
  'h-7 w-full min-w-0 rounded border border-(--c-343946) bg-(--c-111318) px-2 outline-none placeholder:text-gray-600 focus:border-blue-500';

/** Calls an IBM i program: PCML on the left becomes a form, the answer is on the right. */
export default function ProgramCallView({ tab, connection, onChange }: ProgramCallViewProps) {
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [showPcml, setShowPcml] = useState(!tab.pcml);
  const [result, setResult] = useState<ProgramCallResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const safety = connectionSafety(connection);

  const { connectionId, pcml } = tab;
  useEffect(() => {
    if (!pcml.trim()) return;
    let current = true;
    const timer = window.setTimeout(() => {
      connectionsApi.parseProgram(connectionId, pcml).then(
        ({ programs }) => current && setParsed({ pcml, programs, error: null }),
        (reason: unknown) => current && setParsed({ pcml, programs: [], error: errorMessage(reason, 'The PCML could not be read.') }),
      );
    }, PARSE_DELAY_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [connectionId, pcml]);

  const ready = parsed?.pcml === pcml && pcml.trim() ? parsed : null;
  const program = ready?.programs.find((item) => item.name === tab.programName) ?? ready?.programs[0] ?? null;
  const running = tab.callId !== null;
  const valueErrors = useMemo(() => new Map(result?.valueErrors.map((item) => [item.path, item.message])), [result]);
  const blocked = safety.readOnly
    ? 'This connection is read-only: a program may change data.'
    : !program
      ? 'Paste the PCML of a program first.'
      : null;

  const openFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      onChange({ pcml: (await readTextFile(file)).text, programName: null, library: '', program: '' });
    } catch (reason) {
      setError(errorMessage(reason, 'The file could not be read.'));
    }
  };

  const call = async () => {
    if (blocked || running || !program) return;
    const library = tab.library.trim() || program.library;
    const name = tab.program.trim() || program.program;
    if (safety.environment === 'production') {
      const confirmed = await confirmDialog({
        title: 'Call program',
        message: `Call ${library}/${name} on the PRODUCTION connection "${connection?.name ?? ''}"?\n\nThe program really runs and may change data.`,
        confirmLabel: 'Call',
        danger: true,
      });
      if (!confirmed) return;
    }
    const callId = newId();
    setError(null);
    setResult(null);
    onChange({ callId, callStartedAt: Date.now() });
    try {
      setResult(
        await connectionsApi.callProgram(connectionId, {
          callId,
          pcml,
          name: program.name,
          library,
          program: name,
          libraries: libraryNames(tab.libraries),
          ccsid: Number(tab.ccsid) || null,
          timeoutSeconds: Number(tab.timeout) || DEFAULT_TIMEOUT,
          values: tab.values,
        }),
      );
    } catch (reason) {
      setError(errorMessage(reason, 'The program could not be called.'));
    } finally {
      onChange({ callId: null, callStartedAt: null });
    }
  };

  const stop = () => {
    if (tab.callId) void connectionsApi.cancelProgram(connectionId, tab.callId).catch(() => undefined);
  };

  return (
    <div
      className="flex h-full flex-col bg-(--c-111318) text-xs"
      onKeyDown={(event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.defaultPrevented) {
          event.preventDefault();
          void call();
        }
      }}
    >
      <div className="flex h-11 shrink-0 items-center gap-3 whitespace-nowrap border-b border-(--c-292d36) bg-(--c-171a21) px-4">
        <Cpu size={15} className="shrink-0 text-orange-400" />
        <span className="font-semibold text-(--c-e5e7eb)">Call Program</span>
        <span className="min-w-0 truncate text-gray-500">{connection?.name ?? 'Unknown connection'}</span>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          {running ? (
            <button type="button" onClick={stop} title="Stop waiting; the program itself may go on" className="flex items-center gap-1.5 rounded border border-(--c-343946) px-3 py-1 text-red-400 hover:bg-(--c-292e39)">
              <Square size={12} /> Stop
            </button>
          ) : (
            <button type="button" onClick={() => void call()} disabled={blocked !== null} title={blocked ?? 'Call the program (Ctrl+Enter)'} className="flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1 text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40">
              <Play size={12} /> Call
            </button>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[40%] min-w-[320px] max-w-[560px] shrink-0 flex-col gap-4 overflow-auto border-r border-(--c-292d36) p-4">
          <section>
            <div className="mb-2 flex items-center gap-2">
              <button type="button" onClick={() => setShowPcml(!showPcml)} aria-expanded={showPcml} className="flex items-center gap-1 font-semibold text-gray-300 hover:text-white">
                {showPcml ? <ChevronDown size={13} /> : <ChevronRight size={13} />} PCML
              </button>
              <button type="button" onClick={() => fileRef.current?.click()} className="ml-auto flex items-center gap-1 text-gray-400 hover:text-white">
                <FolderOpen size={13} /> Open File…
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".pcml,.xml,.txt"
                className="hidden"
                onChange={(event) => {
                  void openFile(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
            </div>
            {showPcml && (
              <div className="h-56 overflow-hidden rounded border border-(--c-343946)">
                <CodeEditor value={pcml} onChange={(text) => onChange({ pcml: text })} placeholder="Paste the PCML here" ariaLabel="PCML" onRun={() => void call()} />
              </div>
            )}
            {ready?.error && <p className="mt-2 select-text text-red-400">{ready.error}</p>}
            {!ready && pcml.trim() && <p className="mt-2 flex items-center gap-1.5 text-gray-500"><Loader2 size={12} className="animate-spin" /> Reading the PCML…</p>}
          </section>

          {program && ready && (
            <>
              <section className="grid grid-cols-2 gap-3">
                {ready.programs.length > 1 && (
                  <label className="col-span-2 text-gray-400">
                    Program in the PCML
                    <select value={program.name} onChange={(event) => onChange({ programName: event.target.value, library: '', program: '' })} className={`mt-1 ${input}`}>
                      {ready.programs.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                    </select>
                  </label>
                )}
                <label className="text-gray-400">
                  Library
                  <input value={tab.library} onChange={(event) => onChange({ library: event.target.value })} placeholder={program.library} className={`mt-1 font-mono ${input}`} />
                </label>
                <label className="text-gray-400">
                  Program
                  <input value={tab.program} onChange={(event) => onChange({ program: event.target.value })} placeholder={program.program} className={`mt-1 font-mono ${input}`} />
                </label>
                <label className="col-span-2 text-gray-400" title="Replaces the user part of the library list for this call">
                  Library list
                  <input value={tab.libraries} onChange={(event) => onChange({ libraries: event.target.value })} placeholder="As the user has it" className={`mt-1 font-mono ${input}`} />
                </label>
                <label className="text-gray-400">
                  Time limit (seconds)
                  <input type="number" min={1} max={3600} value={tab.timeout} onChange={(event) => onChange({ timeout: event.target.value })} placeholder={String(DEFAULT_TIMEOUT)} className={`mt-1 ${input}`} />
                </label>
                <label className="text-gray-400" title="Character set of text fields, for example 1026 for Turkish">
                  CCSID
                  <input type="number" min={1} max={65534} value={tab.ccsid} onChange={(event) => onChange({ ccsid: event.target.value })} placeholder="As the user has it" className={`mt-1 ${input}`} />
                </label>
              </section>
              <section>
                <h3 className="mb-2 font-semibold text-gray-300">Input</h3>
                {program.parameters.some((field) => field.input) ? (
                  <ProgramFields fields={program.parameters} values={tab.values} onChange={(values) => onChange({ values })} errors={valueErrors} />
                ) : (
                  <p className="text-gray-500">The program takes no input.</p>
                )}
              </section>
            </>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          {running ? (
            <p className="flex items-center gap-2 p-4 text-gray-400"><Loader2 size={13} className="animate-spin" /> Running <RunningTime since={tab.callStartedAt} /></p>
          ) : error ? (
            <p className="select-text p-4 text-red-400">{error}</p>
          ) : result ? (
            <ProgramResult key={`${result.job}:${result.stage}:${result.durationMs}`} result={result} />
          ) : (
            <p className="p-4 text-gray-500">{safety.readOnly ? blocked : 'The answer, the messages and the job log of the call are shown here.'}</p>
          )}
        </div>
      </div>
    </div>
  );
}
