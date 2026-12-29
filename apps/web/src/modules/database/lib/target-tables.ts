export interface TargetChoice {
  name: string;
  /** A table of that name is in the target; else the name is used for a new one. */
  exists: boolean;
}

/** Tables listed at once: a library can hold thousands. */
export const SHOWN_TABLES = 200;

/**
 * What the target table can be for the typed text: the tables that contain it
 * (the same name first, then those that start with it), then the text itself as
 * a new table. `tables` is null while they are not known.
 */
export function targetChoices(tables: string[] | null, typed: string): TargetChoice[] {
  const text = typed.trim();
  const wanted = text.toLowerCase();
  const rank = (name: string) => {
    const lower = name.toLowerCase();
    return name === text ? 0 : lower === wanted ? 1 : lower.startsWith(wanted) ? 2 : 3;
  };
  const found = (tables ?? []).filter((name) => name.toLowerCase().includes(wanted));
  if (text) found.sort((a, b) => rank(a) - rank(b));
  return [...found.slice(0, SHOWN_TABLES).map((name) => ({ name, exists: true })), ...(text && !found.includes(text) ? [{ name: text, exists: false }] : [])];
}
