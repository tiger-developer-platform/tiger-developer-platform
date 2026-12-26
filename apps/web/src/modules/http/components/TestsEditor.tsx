import { Plus, Trash2 } from '../../../core/icons';
import {
  extractRow,
  OPERATOR_LABELS,
  QUERY_SOURCE_LABELS,
  SOURCE_LABELS,
  testRow,
  UNARY_OPERATORS,
  usesPath,
  type ExtractRow,
  type TestOperator,
  type TestRow,
  type ValueSource,
} from '@tiger-developer-platform/http-engine/tests';

interface TestsEditorProps {
  tests: TestRow[];
  extracts: ExtractRow[];
  onTests: (tests: TestRow[]) => void;
  onExtracts: (extracts: ExtractRow[]) => void;
  /** The request is saved in a collection (collection variables can be set). */
  inCollection: boolean;
  /** A scenario step: values are kept for the run only, so there is no scope to choose. */
  scenarioStep?: boolean;
  /** A database step: values are read from the query's result (row count, paths into the rows). */
  query?: boolean;
}

const cellClass =
  'w-full min-w-0 bg-transparent px-2 py-1.5 font-mono text-xs text-(--c-d5d8df) outline-none placeholder:text-(--c-4b5563) focus:bg-(--c-171b24) disabled:opacity-40';
const selectClass =
  'w-full min-w-0 cursor-pointer bg-transparent px-1.5 py-1.5 text-xs text-(--c-d5d8df) outline-none focus:bg-(--c-171b24) [&>option]:bg-(--c-171b24)';
const headClass = 'px-2 py-1.5 font-semibold';
const addClass = 'flex items-center gap-1.5 rounded px-2 py-1 text-xs text-(--c-858d9b) hover:bg-(--c-252a34) hover:text-white';

const pathPlaceholder = (source: ValueSource, query: boolean) =>
  source === 'header' ? 'Content-Type' : source === 'json' ? (query ? '[0].email' : 'data.items[0].id') : '';

const CHECK_SOURCES: ValueSource[] = ['status', 'time', 'header', 'json', 'body'];
const QUERY_CHECK_SOURCES: ValueSource[] = ['status', 'json', 'body', 'time'];
const SAVE_SOURCES = ['json', 'header', 'body', 'status'] as const;
const QUERY_SAVE_SOURCES = ['json', 'body', 'status'] as const;

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title="Remove"
      aria-label={label}
      className="rounded p-1 text-(--c-626b7a) opacity-0 hover:text-red-400 group-hover:opacity-100 focus:opacity-100"
    >
      <Trash2 size={13} />
    </button>
  );
}

/** Checks run on every response, and values saved into variables from it. */
export default function TestsEditor({ tests, extracts, onTests, onExtracts, inCollection, scenarioStep = false, query = false }: TestsEditorProps) {
  const labels = query ? QUERY_SOURCE_LABELS : SOURCE_LABELS;
  const pathHead = query ? 'Path in the rows' : 'Header or path';
  const updateTest = (id: string, patch: Partial<TestRow>) => onTests(tests.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const updateExtract = (id: string, patch: Partial<ExtractRow>) =>
    onExtracts(extracts.map((row) => (row.id === id ? { ...row, ...patch } : row)));

  return (
    <div className="space-y-5 p-3">
      <section>
        <h3 className="mb-1 px-1 text-xs font-semibold text-(--c-c4c9d2)">Checks</h3>
        <p className="mb-2 px-1 text-[11px] text-(--c-626b7a)">
          {query
            ? 'Run on the result: the row count (rows affected for changes), or a value by path, such as [0].email for the email column of the first row. Expected values may use '
            : scenarioStep
              ? "Run on this step's response, besides the request's own checks. Expected values may use "
              : 'Run on every response; the results are under Tests in the response. Expected values may use '}
          <span className="font-mono">{'{{variables}}'}</span>.
        </p>
        {tests.length > 0 && (
          <table className="w-full table-fixed border-collapse text-xs" aria-label="Checks">
            <thead>
              <tr className="text-left text-[10.5px] uppercase tracking-wide text-(--c-626b7a)">
                <th className="w-8" />
                <th className={`${headClass} w-[110px]`}>Value</th>
                <th className={headClass}>{pathHead}</th>
                <th className={`${headClass} w-[150px]`}>Check</th>
                <th className={headClass}>Expected</th>
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {tests.map((row) => (
                <tr key={row.id} className={`group border-t border-(--c-252a33) ${row.enabled ? '' : 'opacity-50'}`}>
                  <td className="text-center">
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(event) => updateTest(row.id, { enabled: event.target.checked })}
                      aria-label="Run this check"
                      className="accent-blue-500"
                    />
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <select
                      aria-label="Value to check"
                      value={row.source}
                      onChange={(event) => updateTest(row.id, { source: event.target.value as ValueSource })}
                      className={selectClass}
                    >
                      {(query ? QUERY_CHECK_SOURCES : CHECK_SOURCES).map((source) => (
                        <option key={source} value={source}>
                          {labels[source]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <input
                      aria-label="Header name or JSON path"
                      value={usesPath(row.source) ? row.path : ''}
                      disabled={!usesPath(row.source)}
                      placeholder={pathPlaceholder(row.source, query)}
                      onChange={(event) => updateTest(row.id, { path: event.target.value })}
                      className={cellClass}
                    />
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <select
                      aria-label="Check"
                      value={row.operator}
                      onChange={(event) => updateTest(row.id, { operator: event.target.value as TestOperator })}
                      className={selectClass}
                    >
                      {(Object.keys(OPERATOR_LABELS) as TestOperator[]).map((operator) => (
                        <option key={operator} value={operator}>
                          {OPERATOR_LABELS[operator]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <input
                      aria-label="Expected value"
                      value={UNARY_OPERATORS.includes(row.operator) ? '' : row.expected}
                      disabled={UNARY_OPERATORS.includes(row.operator)}
                      placeholder={row.operator === 'matches' ? '^[a-f0-9-]+$' : '200'}
                      onChange={(event) => updateTest(row.id, { expected: event.target.value })}
                      className={cellClass}
                    />
                  </td>
                  <td className="text-center">
                    <RemoveButton label="Remove the check" onClick={() => onTests(tests.filter((item) => item.id !== row.id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="mt-1 flex flex-wrap gap-1">
          <button
            type="button"
            className={addClass}
            onClick={() => onTests([...tests, query ? testRow({ source: 'status', operator: 'equals', expected: '1' }) : testRow()])}
          >
            <Plus size={12} />
            Add check
          </button>
          {tests.length === 0 && query && (
            <button
              type="button"
              className={addClass}
              onClick={() => onTests([testRow({ source: 'status', operator: 'greaterThan', expected: '0' })])}
            >
              Returns at least one row
            </button>
          )}
          {tests.length === 0 && !query && (
            <>
              <button
                type="button"
                className={addClass}
                onClick={() => onTests([testRow({ source: 'status', operator: 'lessThan', expected: '400' }), testRow({ source: 'time', operator: 'lessThan', expected: '1000' })])}
              >
                Status is not an error, time under 1 s
              </button>
            </>
          )}
        </div>
      </section>

      <section>
        <h3 className="mb-1 px-1 text-xs font-semibold text-(--c-c4c9d2)">Save to variables</h3>
        <p className="mb-2 px-1 text-[11px] text-(--c-626b7a)">
          {scenarioStep
            ? 'The value is kept for the steps after this one (for example a token). It lives in the run only: environments and collections are not changed.'
            : 'After each response, the value is saved into the variable (for example a token for the next requests). Environment: the active environment; collection: the collection this request is saved in.'}
        </p>
        {extracts.length > 0 && (
          <table className="w-full table-fixed border-collapse text-xs" aria-label="Save to variables">
            <thead>
              <tr className="text-left text-[10.5px] uppercase tracking-wide text-(--c-626b7a)">
                <th className="w-8" />
                <th className={headClass}>Variable</th>
                <th className={`${headClass} w-[110px]`}>From</th>
                <th className={headClass}>{pathHead}</th>
                <th className={headClass} title="Saves a part of the value: the first group of the pattern, or all of its match">
                  Regex (optional)
                </th>
                {!scenarioStep && <th className={`${headClass} w-[130px]`}>Into</th>}
                <th className="w-8" />
              </tr>
            </thead>
            <tbody>
              {extracts.map((row) => (
                <tr key={row.id} className={`group border-t border-(--c-252a33) ${row.enabled ? '' : 'opacity-50'}`}>
                  <td className="text-center">
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      onChange={(event) => updateExtract(row.id, { enabled: event.target.checked })}
                      aria-label="Save this value"
                      className="accent-blue-500"
                    />
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <input
                      aria-label="Variable name"
                      value={row.variable}
                      placeholder="token"
                      onChange={(event) => updateExtract(row.id, { variable: event.target.value })}
                      className={cellClass}
                    />
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <select
                      aria-label="Value to save"
                      value={row.source}
                      onChange={(event) => updateExtract(row.id, { source: event.target.value as ExtractRow['source'] })}
                      className={selectClass}
                    >
                      {(query ? QUERY_SAVE_SOURCES : SAVE_SOURCES).map((source) => (
                        <option key={source} value={source}>
                          {labels[source]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <input
                      aria-label="Header name or JSON path to save"
                      value={usesPath(row.source) ? row.path : ''}
                      disabled={!usesPath(row.source)}
                      placeholder={row.source === 'header' && row.pattern ? 'all headers' : pathPlaceholder(row.source, query)}
                      onChange={(event) => updateExtract(row.id, { path: event.target.value })}
                      className={cellClass}
                    />
                  </td>
                  <td className="border-l border-(--c-252a33)">
                    <input
                      aria-label="Regular expression that picks a part of the value"
                      value={row.pattern}
                      placeholder={row.source === 'body' ? 'name="csrf" value="([^"]+)"' : ''}
                      onChange={(event) => updateExtract(row.id, { pattern: event.target.value })}
                      className={cellClass}
                    />
                  </td>
                  {!scenarioStep && (
                    <td className="border-l border-(--c-252a33)">
                      <select
                        aria-label="Where to save"
                        value={row.scope}
                        onChange={(event) => updateExtract(row.id, { scope: event.target.value as ExtractRow['scope'] })}
                        className={selectClass}
                      >
                        <option value="environment">Environment</option>
                        <option value="collection" disabled={!inCollection}>
                          Collection
                        </option>
                      </select>
                    </td>
                  )}
                  <td className="text-center">
                    <RemoveButton label="Remove the variable" onClick={() => onExtracts(extracts.filter((item) => item.id !== row.id))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <button
          type="button"
          className={`${addClass} mt-1`}
          onClick={() => onExtracts([...extracts, extractRow({ scope: inCollection ? 'collection' : 'environment' })])}
        >
          <Plus size={12} />
          Add variable
        </button>
      </section>
    </div>
  );
}
