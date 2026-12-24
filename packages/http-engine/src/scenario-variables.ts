import type { HttpEnvironmentVariable } from '@tiger-developer-platform/contracts';

import { newId, type KeyValue } from './request.ts';

/*
 * Where the variables of a scenario belong. Those its requests need are kept
 * in the collection, so that a request sent on its own has them too; the
 * scenario reads them from there. Its own list is for values of that scenario
 * only, which win over the collection's.
 */

/** What the service accepts as a collection variable. */
const storable = (row: KeyValue) => /^[^{}\r\n]{1,200}$/.test(row.name.trim()) && row.value.length <= 65_536;

/**
 * A value with a built-in variable ({{$guid}}) is made once per run in a
 * scenario, but on each use in a collection: the scenario keeps its own.
 */
const madePerRun = (row: KeyValue) => /\{\{\s*\$/.test(row.value);

export interface SplitVariables {
  collection: HttpEnvironmentVariable[];
  scenario: KeyValue[];
  /** How many rows went to the collection, or were there already and left the scenario. */
  moved: number;
}

/**
 * Moves scenario variables to a collection. One the collection has with
 * another value stays in the scenario, where it wins as before.
 */
export function moveToCollection(rows: KeyValue[], existing: HttpEnvironmentVariable[] = []): SplitVariables {
  const collection = [...existing];
  let moved = 0;
  const scenario = rows.filter((row) => {
    const name = row.name.trim();
    if (!row.enabled || !name || !storable(row)) return true;
    const same = collection.find((variable) => variable.name.trim() === name);
    if (!same) {
      collection.push({ id: newId(), name, value: row.value, enabled: true, secret: false });
      moved += 1;
      return madePerRun(row);
    }
    if (!same.enabled || same.value !== row.value || madePerRun(row)) return true;
    moved += 1;
    return false;
  });
  return { collection, scenario, moved };
}
