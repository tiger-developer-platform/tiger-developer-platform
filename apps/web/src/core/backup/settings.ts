/*
 * What the UI keeps on the device and a backup takes with it. Open tabs, the
 * request history and recently used items stay out: they can hold secrets and
 * belong to this computer.
 */
const KEYS = [
  'tiger.settings',
  'tiger.chat.prompts',
  'tiger.chat.model',
  'tiger.layout',
  'tiger.documentView',
  'tiger.cellViewer.width',
  'tiger.cellViewer.modes',
  'tiger.http.environment',
  'tiger.http.exportFormat',
];

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The settings for a backup, by storage key. */
export function collectSettings(store: Store = window.localStorage): Record<string, unknown> {
  return Object.fromEntries(
    KEYS.flatMap((key) => {
      try {
        const text = store.getItem(key);
        return text === null ? [] : [[key, JSON.parse(text) as unknown]];
      } catch {
        return [];
      }
    }),
  );
}

/** Puts back the settings of a backup; those it does not have go back to their defaults, and unknown ones are left out. */
export function applySettings(settings: Record<string, unknown>, store: Store = window.localStorage): void {
  for (const key of KEYS) {
    if (settings[key] === undefined) store.removeItem(key);
    else store.setItem(key, JSON.stringify(settings[key]));
  }
}
