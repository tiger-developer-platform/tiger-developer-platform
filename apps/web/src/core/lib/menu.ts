import { useEffect, useRef } from 'react';

export type MenuEntry =
  | {
      label: string;
      /** Displayed shortcut, e.g. "Ctrl+Shift+N". */
      shortcut?: string;
      /**
       * The shortcut is handled app-wide. Otherwise it is only displayed
       * (e.g. the browser already handles Ctrl+C and the SQL editor Ctrl+S).
       */
      global?: boolean;
      disabled?: boolean;
      checked?: boolean;
      /** What the entry is on macOS, where the system has its own (apps/desktop/src/app-menu.cjs). */
      role?: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll' | 'minimize' | 'zoom' | 'close' | 'togglefullscreen' | 'about' | 'updates' | 'settings' | 'quit';
      /** Submenu opened on hover (context menus only). */
      submenu?: MenuEntry[];
      onSelect: () => void;
    }
  | { separator: true };

export interface MenuDefinition {
  label: string;
  items: MenuEntry[];
}

const isMac = window.desktopAPI?.platform === 'darwin';

/** "Ctrl+Shift+N" → "⇧⌘N" on macOS. */
export function formatShortcut(shortcut: string) {
  if (!isMac) return shortcut;

  return shortcut
    .replace(/Ctrl\+(?=(Shift\+|Alt\+)*`$)/, '⌃')
    .replace('Ctrl+', '⌘')
    .replace('Shift+', '⇧')
    .replace('Alt+', '⌥')
    .replace(/^(.*?)(⇧|⌥)/, '$2$1');
}

function matchesShortcut(event: KeyboardEvent, shortcut: string) {
  const parts = shortcut.split('+');
  // Collect the empty last part for shortcuts containing '+', such as "Ctrl+=".
  const key = (parts.at(-1) || '+').toLowerCase();
  const modifiers = new Set(parts.slice(0, -1).map((part) => part.toLowerCase()));

  const ctrl = isMac ? event.metaKey : event.ctrlKey;
  if (ctrl !== modifiers.has('ctrl')) return false;
  if (event.shiftKey !== modifiers.has('shift')) return false;
  if (event.altKey !== modifiers.has('alt')) return false;

  const pressed = event.key.toLowerCase();
  // Depending on the layout, Ctrl+= may also arrive as '+'.
  return pressed === key || (key === '=' && pressed === '+');
}

/** macOS: shows the menus in the system menu bar, and runs what is chosen there. */
export function useSystemMenuBar(menus: MenuDefinition[]) {
  const latest = useRef(menus);
  const shown = JSON.stringify(
    menus.map(({ label, items }) => ({
      label,
      items: items.map((item) =>
        'separator' in item ? item : { label: item.label, shortcut: item.shortcut, disabled: item.disabled, checked: item.checked, role: item.role },
      ),
    })),
  );

  useEffect(() => {
    latest.current = menus;
  }, [menus]);

  useEffect(() => {
    window.desktopAPI?.menuBar?.set(JSON.parse(shown));
  }, [shown]);

  useEffect(() => {
    const menuBar = window.desktopAPI?.menuBar;
    if (!menuBar) return;
    // The page gets a key before the menu bar does. What it left alone, such as
    // the repeats of a key that is held down, must not run here.
    let keyAt = 0;
    const onKeyDown = () => {
      keyAt = Date.now();
    };
    window.addEventListener('keydown', onKeyDown, true);
    const stop = menuBar.onSelect((choice) => {
      if (choice.byKey && Date.now() - keyAt < 1000) return;
      const item = latest.current
        .find((menu) => menu.label === choice.menu)
        ?.items.find((entry) => !('separator' in entry) && entry.label === choice.item);
      if (item && !('separator' in item) && !item.disabled) item.onSelect();
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      stop();
    };
  }, []);
}

/** Runs the `global` menu shortcuts from the keyboard. */
export function useMenuShortcuts(menus: MenuDefinition[], enabled: boolean) {
  const menusRef = useRef(menus);

  useEffect(() => {
    menusRef.current = menus;
  }, [menus]);

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;

      for (const menu of menusRef.current) {
        for (const item of menu.items) {
          if ('separator' in item || !item.global || !item.shortcut || item.disabled) continue;

          if (matchesShortcut(event, item.shortcut)) {
            event.preventDefault();
            item.onSelect();
            return;
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
