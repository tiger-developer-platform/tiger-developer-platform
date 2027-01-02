
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function readArgument(name) {
  const prefix = `--${name}=`;
  const value = process.argv
    .find((arg) => arg.startsWith(prefix))
    ?.slice(prefix.length);

  return value && value !== 'null' ? value : null;
}

contextBridge.exposeInMainWorld('desktopAPI', {
  isDesktop: true,
  platform: process.platform,
  sessionToken: readArgument('tiger-session-token'),
  serviceUrl: readArgument('tiger-service-url'),
  /** kind: 'sqlite' | 'sqlite-new' | 'ssh-key' | 'folder' | 'server-archive'; returns null if cancelled. */
  selectFile: (kind) => ipcRenderer.invoke('tiger:select-file', kind),
  /** SQL script files on disk (open / save / save as, remembered per tab). */
  files: {
    open: (options) => ipcRenderer.invoke('tiger:sql-open', options ?? {}),
    /** Reads a file dropped on the window (by its path). */
    read: (filePath) => ipcRenderer.invoke('tiger:sql-read', filePath),
    saveAs: (options) => ipcRenderer.invoke('tiger:sql-save-as', options),
    save: (options) => ipcRenderer.invoke('tiger:sql-save', options),
    rename: (options) => ipcRenderer.invoke('tiger:sql-rename', options),
    reveal: (filePath) => ipcRenderer.invoke('tiger:sql-reveal', filePath),
    trash: (filePath) => ipcRenderer.invoke('tiger:trash', filePath),
    /** Path of a dropped File object (empty when it has none). */
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file) || null;
      } catch {
        return null;
      }
    },
  },
  /** Window command from the menu (copy, reload, zoomIn, minimize, quit …). */
  windowCommand: (command) => ipcRenderer.invoke('tiger:window-command', command),
  /** macOS: the menus of this window, for the system menu bar. */
  ...(process.platform === 'darwin' && {
    menuBar: {
      set: (menus) => ipcRenderer.send('tiger:set-menus', menus),
      /** An entry was chosen. Returns a function that stops listening. */
      onSelect: (listener) => {
        const handler = (_event, choice) => listener(choice);
        ipcRenderer.on('tiger:menu-select', handler);
        return () => ipcRenderer.removeListener('tiger:menu-select', handler);
      },
    },
  }),
  /** Matches the title bar button colors to the theme. */
  setTheme: (theme) => ipcRenderer.send('tiger:set-theme', theme),
  /** Memory usage of the Electron processes. */
  memory: () => ipcRenderer.invoke('tiger:memory'),
  /** Extra windows: tabs moved out of the main window. */
  windows: {
    /** Opens (or focuses) the window with this id, optionally at a screen point. */
    open: (id, point) => ipcRenderer.invoke('tiger:open-window', id, point ?? null),
    /** Ids of the extra windows that are open. */
    list: () => ipcRenderer.invoke('tiger:list-windows'),
    /** Main window: an extra window closed. Returns a function that stops listening. */
    onClosed: (listener) => {
      const handler = (_event, id) => listener(id);
      ipcRenderer.on('tiger:window-closed', handler);
      return () => ipcRenderer.removeListener('tiger:window-closed', handler);
    },
  },
  /** App updates from GitHub Releases (see updater.cjs). */
  updates: {
    getState: () => ipcRenderer.invoke('tiger:update-state'),
    check: () => ipcRenderer.invoke('tiger:update-check'),
    /** Downloads the update, or opens the release page when it cannot be installed automatically. */
    download: () => ipcRenderer.invoke('tiger:update-download'),
    /** Restarts into the downloaded update. */
    install: () => ipcRenderer.invoke('tiger:update-install'),
    openReleases: () => ipcRenderer.invoke('tiger:update-open-releases'),
    /** Returns a function that stops listening. */
    onState: (listener) => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on('tiger:update-state', handler);
      return () => ipcRenderer.removeListener('tiger:update-state', handler);
    },
  },
});
