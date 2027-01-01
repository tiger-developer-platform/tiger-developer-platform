import { useMemo, useState } from 'react';
import type { ProgramCallResponse, ProgramMessage, ProgramOutput } from '@tiger-developer-platform/contracts';

import SubTabs from '../../../core/components/SubTabs';
import { AlertTriangle, Check, Copy } from '../../../core/icons';
import { causeOf, isUnreadable, jobStatusText, meaningOf, messagesText, unreadablePlaces, valueText } from '../lib/programCall';
import { formatRunTime } from '../lib/runTime';
import ResultGrid from './ResultGrid';

type Panel = 'response' | 'messages' | 'log';

const STAGE_TITLE: Record<ProgramCallResponse['stage'], string> = {
  done: 'The program finished',
  values: 'Not called: check the values',
  connect: 'Could not connect',
  libraries: 'Not called: the library list could not be set',
  program: 'The program failed',
  timeout: 'The program did not finish in time',
  cancelled: 'Stopped waiting',
};

const TYPE_CLASS: Partial<Record<ProgramMessage['type'], string>> = {
  escape: 'text-red-400',
  inquiry: 'text-amber-400',
  notify: 'text-amber-400',
  diagnostic: 'text-amber-400',
};

type Table = Extract<ProgramOutput, { kind: 'table' }>;

/** Answer of a program call: its values, the messages and the job log. */
export default function ProgramResult({ result }: { result: ProgramCallResponse }) {
  const [panel, setPanel] = useState<Panel>(
    result.stage === 'done' ? 'response' : result.messages.length === 0 && result.jobLog.length > 0 ? 'log' : 'messages',
  );
  const [copied, setCopied] = useState(false);
  const cause = useMemo(() => causeOf(result), [result]);
  const places = useMemo(() => (result.badValues ? unreadablePlaces(result.outputs) : []), [result]);
  const ok = result.stage === 'done';
  const shown = panel === 'messages' ? result.messages : result.jobLog;

  const copy = async () => {
    await navigator.clipboard.writeText(messagesText(shown));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="max-h-[45%] shrink-0 select-text space-y-2 overflow-auto border-b border-(--c-292d36) px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <strong className={ok ? 'text-emerald-400' : 'text-red-400'}>{STAGE_TITLE[result.stage]}</strong>
          {result.durationMs > 0 && <span className="text-gray-400">{formatRunTime(result.durationMs)}</span>}
          {result.job && <span className="text-gray-500">Job {result.job}</span>}
          {result.ccsid && <span className="text-gray-500">CCSID {result.ccsid}</span>}
          {result.libraries && result.libraries.length > 0 && (
            <span className="min-w-0 truncate text-gray-500" title={result.libraries.join(' ')}>Libraries {result.libraries.join(' ')}</span>
          )}
        </div>
        {cause && (
          <div>
            <p className="text-(--c-e5e7eb)">
              {cause.id && <span className="mr-2 font-mono text-red-400">{cause.id}</span>}
              {cause.text}
            </p>
            {cause.from && <p className="text-gray-400">In {cause.from}</p>}
            {meaningOf(cause.id) && <p className="mt-1 text-sky-400">{meaningOf(cause.id)}</p>}
          </div>
        )}
        {result.error && (!cause || result.stage === 'timeout') && <p className="text-(--c-e5e7eb)">{result.error}</p>}
        {result.stage === 'connect' && (
          <p className="text-gray-400">Programs are called over the sign-on and remote command servers (ports 449, 8476 and 8475, with TLS 9476 and 9475), not over the database port. A firewall may have to allow them.</p>
        )}
        {jobStatusText(result.jobStatus) && <p className="text-amber-400">{jobStatusText(result.jobStatus)}</p>}
        {result.badValues > 0 && (
          <Warning>
            {result.badValues.toLocaleString()} {result.badValues === 1 ? 'value cannot' : 'values cannot'} be read as the type in the PCML and {result.badValues === 1 ? 'is' : 'are'} shown in red as bytes. The program wrote something else there, or the PCML does not fit the program.
            <span className="mt-1 block font-mono text-gray-400">{places.map((place) => <span key={place} className="block">{place}</span>)}</span>
          </Warning>
        )}
        {result.unwrittenRows > 0 && (
          <Warning>
            {result.unwrittenRows.toLocaleString()} empty {result.unwrittenRows === 1 ? 'row has' : 'rows have'} number fields the program never filled. A Java program that reads {result.unwrittenRows === 1 ? 'it' : 'them'} gets a NumberFormatException although the call succeeded. Read only the filled rows there, or have the program clear the whole array first.
          </Warning>
        )}
        {result.cut && <Warning>The answer is too large to show whole; what is missing is left out.</Warning>}
      </div>

      <SubTabs
        label="Result"
        value={panel}
        onChange={setPanel}
        items={[
          { id: 'response', label: 'Response' },
          { id: 'messages', label: 'Messages', badge: result.messages.length },
          { id: 'log', label: 'Job log', badge: result.jobLog.length },
        ]}
        actions={
          panel !== 'response' && shown.length > 0 ? (
            <button type="button" onClick={() => void copy()} className="flex items-center gap-1 text-gray-400 hover:text-white">
              {copied ? <Check size={13} /> : <Copy size={13} />} Copy
            </button>
          ) : undefined
        }
      />

      {panel === 'response' ? (
        <Response outputs={result.outputs} ok={ok} />
      ) : (
        <Messages
          messages={shown}
          empty={panel === 'messages' ? 'The program sent no messages.' : result.jobLogError ? `The job log could not be read: ${result.jobLogError}` : 'Nothing was written to the job log during the call.'}
        />
      )}
    </div>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex gap-2 text-amber-300">
      <AlertTriangle size={13} className="mt-0.5 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Messages({ messages, empty }: { messages: ProgramMessage[]; empty: string }) {
  if (messages.length === 0) return <p className="p-4 text-gray-500">{empty}</p>;
  return (
    <ul className="min-h-0 flex-1 select-text divide-y divide-(--c-292d36) overflow-auto">
      {messages.map((message, index) => (
        <li key={index} className="px-4 py-2">
          <p>
            <span className={`mr-2 font-mono ${TYPE_CLASS[message.type] ?? 'text-gray-400'}`}>{message.id ?? '—'}</span>
            <span className="text-(--c-e5e7eb)">{message.text}</span>
          </p>
          <p className="text-gray-500">
            {[message.type, `severity ${message.severity}`, message.time && new Date(message.time).toLocaleTimeString(), message.from && `from ${message.from}`, message.to && `to ${message.to}`].filter(Boolean).join(' · ')}
          </p>
          {meaningOf(message.id) && <p className="text-sky-400">{meaningOf(message.id)}</p>}
          {message.help && (
            <details className="mt-1 text-gray-400">
              <summary className="cursor-pointer hover:text-white">Help</summary>
              <p className="whitespace-pre-wrap pt-1">{message.help}</p>
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Tables inside structures are listed with the others. */
function tablesOf(outputs: ProgramOutput[], prefix = ''): Table[] {
  return outputs.flatMap((output) =>
    output.kind === 'table' ? [{ ...output, name: prefix + output.name }] : output.kind === 'struct' ? tablesOf(output.children, `${prefix}${output.name}.`) : [],
  );
}

function Response({ outputs, ok }: { outputs: ProgramOutput[]; ok: boolean }) {
  const [chosen, setChosen] = useState(0);
  const tables = useMemo(() => tablesOf(outputs), [outputs]);
  if (!ok) return <p className="p-4 text-gray-500">There is no answer, because the program did not finish.</p>;
  if (outputs.length === 0) return <p className="p-4 text-gray-500">The program returns no values.</p>;
  const table = tables[chosen];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className={`select-text overflow-auto px-4 py-2 ${table ? 'max-h-[40%] shrink-0' : 'flex-1'}`}>
        <Values outputs={outputs} />
      </div>
      {tables.length > 1 && (
        <label className="flex shrink-0 items-center gap-2 border-t border-(--c-292d36) px-4 py-1.5 text-gray-400">
          Table
          <select value={chosen} onChange={(event) => setChosen(Number(event.target.value))} className="rounded border border-(--c-343946) bg-(--c-111318) px-1 py-0.5">
            {tables.map((item, index) => <option key={item.name} value={index}>{item.name}</option>)}
          </select>
        </label>
      )}
      {table && <TableView key={table.name} table={table} />}
    </div>
  );
}

function Values({ outputs }: { outputs: ProgramOutput[] }) {
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
      {outputs.map((output) => {
        if (output.kind === 'table') return null;
        return (
          <div key={output.name} className="contents">
            <dt className="text-gray-400" title={output.label}>{output.name}</dt>
            <dd className="min-w-0 break-words font-mono">
              {output.kind === 'struct' ? <Values outputs={output.children} /> : isUnreadable(output.value) ? <span className="text-red-400">{output.value.hex}</span> : output.value === '' ? <span className="text-gray-600">blank</span> : output.value}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

const ROW = 'Row';

function TableView({ table }: { table: Table }) {
  const [all, setAll] = useState(false);
  const shown = useMemo(() => (all ? table.rows : table.rows.filter((row) => !row.empty)), [all, table]);
  // The entry's own number comes first: hidden empty rows leave gaps.
  const columns = useMemo(() => [ROW, ...table.columns.map((column) => (column.name === ROW ? `${ROW} ` : column.name))], [table]);
  const rows = useMemo(
    () => shown.map((row) => Object.fromEntries([[ROW, row.row], ...row.cells.map((cell, index) => [columns[index + 1], valueText(cell)])]) as Record<string, unknown>),
    [shown, columns],
  );
  const columnInfo = useMemo(() => Object.fromEntries(table.columns.map((column, index) => [columns[index + 1], { type: column.label }])), [table, columns]);
  const unreadable = (rowIndex: number, column: string) => {
    const index = columns.indexOf(column) - 1;
    const cell = index >= 0 ? shown[rowIndex]?.cells[index] : undefined;
    return cell !== undefined && isUnreadable(cell);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col border-t border-(--c-292d36)">
      <div className="flex shrink-0 items-center gap-4 px-4 py-1.5 text-gray-400">
        <span><strong className="text-(--c-e5e7eb)">{table.name}</strong> · {table.filled.toLocaleString()} filled of {table.count.toLocaleString()} rows</span>
        {table.filled < table.rows.length && (
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} /> Show empty rows
          </label>
        )}
      </div>
      <ResultGrid columns={columns} rows={rows} columnInfo={columnInfo} searchable isCellInvalid={unreadable} tableName={table.name} databaseType="db2i" />
    </div>
  );
}
