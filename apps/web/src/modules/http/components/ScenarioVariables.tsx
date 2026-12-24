import type { HttpCollection } from '@tiger-developer-platform/contracts';

import type { KeyValue } from '@tiger-developer-platform/http-engine/request';
import { moveToCollection } from '@tiger-developer-platform/http-engine/scenario-variables';

import { FolderTree, Lock, Pencil } from '../../../core/icons';
import KeyValueEditor from './KeyValueEditor';

interface ScenarioVariablesProps {
  rows: KeyValue[];
  /** Collections of the scenario's requests, in step order. */
  collections: HttpCollection[];
  onChange: (rows: KeyValue[]) => void;
  /** Opens the variables of a collection. */
  onEditCollection: (collection: HttpCollection) => void;
  /** Moves the scenario's variables to its collection. */
  onMove: (collection: HttpCollection) => void;
}

/** The variables a scenario reads from its collections (read-only) and its own, which win over them. */
export default function ScenarioVariables({ rows, collections, onChange, onEditCollection, onMove }: ScenarioVariablesProps) {
  const own = new Set(rows.filter((row) => row.enabled).map((row) => row.name.trim()));
  const target = collections.length === 1 ? collections[0] : null;
  const movable = target ? moveToCollection(rows, target.variables).moved : 0;

  return (
    <div className="h-full overflow-auto">
      {collections.map((collection) => {
        const variables = collection.variables.filter((variable) => variable.enabled && variable.name.trim());
        return (
          <section key={collection.id} aria-label={`Variables of ${collection.name}`} className="border-b border-(--c-252a33) pb-2">
            <div className="flex items-center gap-2 px-3 pb-1 pt-3 text-xs">
              <FolderTree size={13} className="shrink-0 text-(--c-737d8d)" />
              <span className="min-w-0 truncate text-(--c-d5d8df)">
                From the collection <span className="font-medium">{collection.name}</span>
              </span>
              <span className="flex-1" />
              <button type="button" onClick={() => onEditCollection(collection)} className="flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-blue-400 hover:bg-(--c-252a33)">
                <Pencil size={12} /> Edit in collection
              </button>
            </div>
            {variables.length ? (
              <table className="w-full table-fixed border-collapse text-xs" aria-label={`Variables of ${collection.name}`}>
                <tbody>
                  {variables.map((variable) => {
                    const replaced = own.has(variable.name.trim());
                    return (
                      <tr key={variable.id} className="border-t border-(--c-252a33) font-mono text-(--c-9ca3af)">
                        <td className="truncate py-1.5 pl-3 pr-2.5" title={variable.name}>
                          {variable.name}
                        </td>
                        <td className={`truncate border-l border-(--c-252a33) px-2.5 py-1.5 ${replaced ? 'line-through opacity-60' : ''}`} title={variable.secret ? undefined : variable.value}>
                          {variable.secret ? (
                            <span className="inline-flex items-center gap-1">
                              <Lock size={11} className="text-amber-400" /> ••••••
                            </span>
                          ) : (
                            variable.value
                          )}
                        </td>
                        <td className="w-[150px] px-2.5 py-1.5 font-sans text-[11px] text-amber-300">{replaced && 'replaced below'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <p className="px-3 pb-1 text-[11px] text-(--c-626b7a)">It has no variables.</p>
            )}
          </section>
        );
      })}
      <div className="flex items-center gap-2 px-3 pt-3 text-xs">
        <span className="font-medium text-(--c-d5d8df)">Only in this scenario</span>
        <span className="flex-1" />
        {target && movable > 0 && (
          <button
            type="button"
            title="Keeps them in the collection, so that its requests can also be sent on their own"
            onClick={() => onMove(target)}
            className="shrink-0 rounded border border-(--c-343a46) px-2 py-1 text-(--c-d5d8df) hover:bg-(--c-252a34)"
          >
            Move {movable} to the collection
          </button>
        )}
      </div>
      <p className="px-3 pb-1 pt-1 text-[11px] leading-relaxed text-(--c-626b7a)">
        Test data used as <span className="font-mono">{'{{name}}'}</span> in this scenario&apos;s steps; requests sent on their own do not have it. It wins over the
        environment and collection values; values saved by steps and data file rows win over it. Keep secrets in an environment. A value of{' '}
        <span className="font-mono">{'{{$guid}}'}</span> is made once per run, so all steps share it.
      </p>
      <KeyValueEditor rows={rows} onChange={onChange} label="Scenario variables" namePlaceholder="Variable" valuePlaceholder="Value" />
    </div>
  );
}
