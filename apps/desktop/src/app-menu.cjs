/**
 * The macOS menu bar. Its menus are those the UI draws in the title bar on
 * Windows and Linux: each window sends what its menus contain, and a choice is
 * sent back to it. The menu bar shows the menus of the focused window.
 */
const { app, BrowserWindow, ipcMain, Menu } = require('electron');

/** Entries macOS handles itself (also in text fields and dialogs). */
const ROLES = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'minimize', 'zoom', 'close', 'togglefullscreen']);
/** The first menu, which is named after the app, has these; Quit is only there. */
const APP_ROLES = ['about', 'updates', 'settings'];
const KEY = /^([A-Z0-9]|F([1-9]|1\d|2[0-4])|[-=,.;/\\[\]'`]|Enter|Tab|Space|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right)$/;
const MAX_ENTRIES = 200;

/** "Ctrl+Shift+N" → "Cmd+Shift+N" (not with `, as Cmd+` switches windows); undefined for what macOS would not take. */
function acceleratorOf(shortcut) {
  if (typeof shortcut !== 'string' || !shortcut) return undefined;
  const parts = shortcut.split('+');
  const key = parts.pop();
  if (!KEY.test(key) || !parts.every((part) => ['Ctrl', 'Shift', 'Alt'].includes(part))) return undefined;
  return [...parts.map((part) => (part !== 'Ctrl' ? part : key === '`' ? 'Ctrl' : 'Cmd')), key].join('+');
}

/** Keeps only what a menu may have. */
function readMenus(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).flatMap((menu) =>
    typeof menu?.label === 'string' && Array.isArray(menu.items)
      ? [{ label: menu.label, items: menu.items.slice(0, MAX_ENTRIES).filter((item) => item?.separator === true || typeof item?.label === 'string') }]
      : [],
  );
}

/** No separators at the ends or next to each other. */
const tidy = (items) =>
  items.filter((item, index) => item.type !== 'separator' || (index < items.length - 1 && index > 0 && items[index - 1].type !== 'separator'));

/** Template of the menu bar. select(menu, item, byKey) is called with the labels of the chosen entry. */
function menuTemplate(menus, select) {
  const entryOf = (menu, item) => {
    if (item.separator) return { type: 'separator' };
    const shared = { label: item.label, enabled: item.disabled !== true };
    // Cmd+W closes a tab.
    if (ROLES.has(item.role)) return { ...shared, role: item.role, ...(item.role === 'close' && { accelerator: 'Shift+Cmd+W' }) };
    return {
      ...shared,
      accelerator: acceleratorOf(item.shortcut),
      ...(typeof item.checked === 'boolean' && { type: 'checkbox', checked: item.checked }),
      click: (_item, _window, event) => select(menu.label, item.label, event?.triggeredByAccelerator === true),
    };
  };
  const own = APP_ROLES.flatMap((role) => {
    for (const menu of menus) {
      const item = menu.items.find((entry) => entry.role === role);
      if (item) return [entryOf(menu, item)];
    }
    return [];
  });
  return [
    {
      label: app.name,
      submenu: [
        ...own,
        ...(own.length ? [{ type: 'separator' }] : []),
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    ...menus.map((menu) => ({
      label: menu.label,
      // macOS adds the open windows to the one and a search field to the other.
      ...(menu.label === 'Window' && { role: 'window' }),
      ...(menu.label === 'Help' && { role: 'help' }),
      submenu: tidy(menu.items.filter((item) => item.role !== 'quit').map((item) => entryOf(menu, item))),
    })),
  ];
}

/** Starts with a menu that has what text fields need, until the window has sent its own. */
function initAppMenu({ isAllowed }) {
  const sent = new Map();

  const show = (contents) => {
    const menus = contents && sent.get(contents.id);
    if (!menus) {
      Menu.setApplicationMenu(Menu.buildFromTemplate([...menuTemplate([], () => undefined), { role: 'editMenu' }, { role: 'windowMenu' }]));
      return;
    }
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(
        menuTemplate(menus, (menu, item, byKey) => {
          if (contents.isDestroyed()) return;
          const window = BrowserWindow.fromWebContents(contents);
          if (window?.isMinimized()) window.restore();
          contents.send('tiger:menu-select', { menu, item, byKey });
        }),
      ),
    );
  };

  ipcMain.on('tiger:set-menus', (event, value) => {
    if (!isAllowed(event)) return;
    const contents = event.sender;
    if (!sent.has(contents.id)) {
      const { id } = contents;
      contents.once('destroyed', () => sent.delete(id));
    }
    sent.set(contents.id, readMenus(value));
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused || focused.webContents === contents) show(contents);
  });

  app.on('browser-window-focus', (_event, window) => show(window.webContents));
  // The app stays open without a window.
  app.on('window-all-closed', () => show(null));
  show(null);
}

module.exports = { initAppMenu, menuTemplate, acceleratorOf };
