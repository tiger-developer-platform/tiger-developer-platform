import { useState } from 'react';

import CodeEditor from '../../../core/components/CodeEditor';
import { ChevronLeft, Loader2, RefreshCw, Search } from '../../../core/icons';
import { fieldSnippet, graphqlVariablesProblem, operationName, type GraphqlDraft, type GraphqlSchema, type SchemaField } from '@tiger-developer-platform/http-engine/graphql';

interface GraphqlEditorProps {
  graphql: GraphqlDraft;
  onChange: (graphql: GraphqlDraft) => void;
  onRun: () => void;
  schema: GraphqlSchema | null;
  /** Reads the schema from the request's address; rejects with a readable error. */
  onFetchSchema: () => Promise<void>;
}

/** Query and variables of a GraphQL request, with a schema explorer. */
export default function GraphqlEditor({ graphql, onChange, onRun, schema, onFetchSchema }: GraphqlEditorProps) {
  const [loading, setLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [showSchema, setShowSchema] = useState(false);
  const variablesProblem = graphqlVariablesProblem(graphql.variables);
  const operation = operationName(graphql.query);

  const fetchSchema = async () => {
    setLoading(true);
    setSchemaError(null);
    setShowSchema(true);
    try {
      await onFetchSchema();
    } catch (error) {
      setSchemaError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 border-t border-(--c-252a33)">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 py-1 text-[11px] text-(--c-626b7a)">
          <span className="font-semibold uppercase tracking-wide">Query</span>
          {operation && <span className="truncate font-mono">{operation}</span>}
          <span className="ml-auto" />
          <button
            type="button"
            onClick={() => (schema && !showSchema ? setShowSchema(true) : void fetchSchema())}
            disabled={loading}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-(--c-aab1bd) hover:bg-(--c-1d222c) hover:text-(--c-e6e8ec) disabled:opacity-50"
            title="Read the schema from the server with an introspection query"
          >
            {loading ? <Loader2 size={11} className="animate-spin" /> : <Search size={11} />}
            Schema
          </button>
        </div>
        <div className="min-h-0 flex-[3] border-t border-(--c-252a33)">
          <CodeEditor
            value={graphql.query}
            onChange={(query) => onChange({ ...graphql, query })}
            placeholder={'query {\n  me { id name }\n}'}
            onRun={onRun}
            ariaLabel="GraphQL query"
          />
        </div>
        <div className="flex shrink-0 items-center gap-2 border-t border-(--c-252a33) px-3 py-1 text-[11px] text-(--c-626b7a)">
          <span className="font-semibold uppercase tracking-wide">Variables</span>
          {variablesProblem && <span className="truncate text-amber-300">{variablesProblem}</span>}
        </div>
        <div className="min-h-0 flex-[2] border-t border-(--c-252a33)">
          <CodeEditor
            value={graphql.variables}
            onChange={(variables) => onChange({ ...graphql, variables })}
            language="json"
            placeholder={'{ "id": 1 }'}
            onRun={onRun}
            ariaLabel="GraphQL variables"
          />
        </div>
      </div>
      {showSchema && (
        <SchemaExplorer
          schema={schema}
          loading={loading}
          error={schemaError}
          onReload={() => void fetchSchema()}
          onClose={() => setShowSchema(false)}
          onInsert={(text) => onChange({ ...graphql, query: graphql.query.trim() ? `${graphql.query.trimEnd()}\n\n${text}` : text })}
        />
      )}
    </div>
  );
}

function SchemaExplorer({
  schema,
  loading,
  error,
  onReload,
  onClose,
  onInsert,
}: {
  schema: GraphqlSchema | null;
  loading: boolean;
  error: string | null;
  onReload: () => void;
  onClose: () => void;
  onInsert: (text: string) => void;
}) {
  /** Types opened, the last one shown (empty: the root operations). */
  const [path, setPath] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const current = path.length && schema ? schema.types[path[path.length - 1]] : undefined;
  const open = (name: string) => {
    if (!schema?.types[name] || schema.types[name].kind === 'SCALAR') return;
    setPath([...path, name]);
    setFilter('');
  };
  const match = (field: SchemaField) => !filter || field.name.toLowerCase().includes(filter.toLowerCase());

  const fieldRow = (field: SchemaField, operation: string | null) => {
    const target = schema?.types[field.type.name];
    const navigable = target !== undefined && target.kind !== 'SCALAR';
    return (
      <li key={field.name} className="group rounded px-2 py-1 hover:bg-(--c-171b24)">
        <div className="flex items-baseline gap-1 font-mono text-[11px]">
          <span className={field.deprecated ? 'text-(--c-626b7a) line-through' : 'text-(--c-d5d8df)'}>{field.name}</span>
          {field.args.length > 0 && (
            <span className="text-(--c-626b7a)">
              ({field.args.map((arg) => `${arg.name}: ${arg.type.label}`).join(', ')})
            </span>
          )}
          <span className="text-(--c-626b7a)">:</span>
          {navigable ? (
            <button type="button" onClick={() => open(field.type.name)} className="text-sky-300 hover:underline">
              {field.type.label}
            </button>
          ) : (
            <span className="text-amber-200/80">{field.type.label}</span>
          )}
          {operation && schema && (
            <button
              type="button"
              onClick={() => onInsert(fieldSnippet(schema, operation, field))}
              className="ml-auto shrink-0 rounded px-1 font-sans text-[10.5px] text-blue-400 opacity-0 hover:bg-(--c-1d222c) group-hover:opacity-100 focus:opacity-100"
              title="Add a query for this field to the editor"
            >
              Insert
            </button>
          )}
        </div>
        {field.description && <p className="mt-0.5 line-clamp-2 text-[10.5px] text-(--c-858d9b)">{field.description}</p>}
      </li>
    );
  };

  return (
    <aside aria-label="GraphQL schema" className="flex w-[300px] shrink-0 flex-col border-l border-(--c-252a33) bg-(--c-12151c)">
      <div className="flex shrink-0 items-center gap-1 border-b border-(--c-252a33) px-2 py-1 text-[11px]">
        {path.length > 0 && (
          <button type="button" onClick={() => setPath(path.slice(0, -1))} className="rounded p-0.5 text-(--c-aab1bd) hover:bg-(--c-1d222c)" aria-label="Back">
            <ChevronLeft size={13} />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate font-semibold text-(--c-aab1bd)">{current ? current.name : 'Schema'}</span>
        <button type="button" onClick={onReload} disabled={loading} className="rounded p-0.5 text-(--c-aab1bd) hover:bg-(--c-1d222c) disabled:opacity-50" aria-label="Read the schema again">
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
        </button>
        <button type="button" onClick={onClose} className="rounded px-1 text-(--c-aab1bd) hover:bg-(--c-1d222c)" aria-label="Close the schema">
          ×
        </button>
      </div>
      {schema && (
        <input
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder="Filter fields"
          aria-label="Filter fields"
          className="mx-2 mt-2 shrink-0 rounded border border-(--c-2b303b) bg-(--c-171b24) px-2 py-1 text-xs text-(--c-d5d8df) outline-none focus:border-blue-500"
        />
      )}
      <div className="min-h-0 flex-1 overflow-auto p-1">
        {error && <p className="m-1 break-words rounded bg-red-500/10 p-2 text-[11px] text-red-300">{error}</p>}
        {!schema && !error && (
          <p className="p-2 text-[11px] text-(--c-858d9b)">{loading ? 'Reading the schema…' : 'The schema is read from the request address with its headers and auth.'}</p>
        )}
        {schema && !current &&
          schema.roots.map((root) => (
            <section key={root.operation} className="mb-2">
              <p className="px-2 pt-1 text-[10.5px] font-semibold uppercase tracking-wide text-(--c-626b7a)">{root.operation}</p>
              <ul>{schema.types[root.type].fields.filter(match).map((field) => fieldRow(field, root.operation))}</ul>
            </section>
          ))}
        {current && (
          <>
            <p className="px-2 pb-1 pt-1 text-[10.5px] uppercase tracking-wide text-(--c-626b7a)">{current.kind.toLowerCase().replace('_', ' ')}</p>
            {current.description && <p className="px-2 pb-1 text-[11px] text-(--c-858d9b)">{current.description}</p>}
            <ul>{current.fields.filter(match).map((field) => fieldRow(field, null))}</ul>
            {current.enumValues.length > 0 && (
              <ul className="px-2 font-mono text-[11px] text-amber-200/80">
                {current.enumValues.filter((value) => !filter || value.toLowerCase().includes(filter.toLowerCase())).map((value) => (
                  <li key={value} className="py-0.5">{value}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
