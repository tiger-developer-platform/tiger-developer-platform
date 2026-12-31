import { useEffect, useRef } from 'react';

/**
 * Opens an item of another module in its tab, or shows the tab that already
 * has it (for example, a request of the HTTP client from a load test).
 * Modules do not import each other; the owner registers how it opens a kind.
 */
/** `migration:new`, `database:table`: the id is JSON (see NewMigration and TableItem). */
export type ItemKind = 'http:request' | 'http:scenario' | 'migration:new' | 'database:table';

/** A migration from a schema, or from one of its tables. */
export interface NewMigration {
  kind: 'insert' | 'update';
  connectionId?: string;
  schema?: string;
  table?: string;
}

export interface TableItem {
  connectionId: string;
  schema: string;
  table: string;
}

const openers = new Map<ItemKind, (id: string) => void>();

export const openItem = (kind: ItemKind, id: string): void => openers.get(kind)?.(id);

/** Registers how a kind is opened (the latest function is used). */
export function useItemOpener(kind: ItemKind, open: (id: string) => void): void {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    const opener = (id: string) => latest.current(id);
    openers.set(kind, opener);
    return () => {
      if (openers.get(kind) === opener) openers.delete(kind);
    };
  }, [kind]);
}
