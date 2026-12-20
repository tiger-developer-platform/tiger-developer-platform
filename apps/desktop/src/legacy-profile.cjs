/**
 * Takes over the data of the app's previous name, Tiger Database Studio.
 *
 *  - Portable build: the "Tiger Database Studio Data" folder next to the exe is
 *    copied to the new data folder (it also holds studio.sqlite).
 *  - Installed build: the old Chromium profile's storage (Local Storage,
 *    IndexedDB) is copied into the new profile. The local service copies its
 *    own files (studio.sqlite, drivers) from the old data folder.
 *  - Production UI: the UI's origin changed (app://tiger-database-studio to
 *    app://tiger-developer-platform), so localStorage and the custom fonts in
 *    IndexedDB are read under the old origin and written under the new one.
 *
 * The old folders are left in place. Everything runs once: when the new
 * profile has no storage of its own yet.
 */
const { BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const LEGACY_NAME = 'Tiger Database Studio';
const LEGACY_PORTABLE_FOLDER = 'Tiger Database Studio Data';
const LEGACY_APP_HOST = 'tiger-database-studio';

/** Chromium profile folders that hold the UI's own data. */
const PROFILE_STORAGE = ['Local Storage', 'IndexedDB'];
/** Written once the origin's data has been moved, so it is not moved again. */
const ORIGIN_MARKER = 'legacy-origin-migrated';
/** Page served at both origins while the data is moved (no app code runs). */
const BLANK_PATH = '/__legacy-migration';
/** IndexedDB database of the custom fonts (apps/web/src/core/lib/fonts.ts). */
const FONT_DATABASE = 'tiger-fonts';
const FONT_STORE = 'files';

const copy = (from, to) => fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: false });

/**
 * Before the app is ready (Chromium opens the profile then). Returns true when
 * the old profile was copied, so the origin's data still has to be moved.
 */
function takeOverLegacyFolders(app, { portableDir, userDataDir }) {
  try {
    if (portableDir) {
      const legacy = path.join(portableDir, LEGACY_PORTABLE_FOLDER);
      if (!fs.existsSync(userDataDir) && fs.existsSync(legacy)) {
        copy(legacy, userDataDir);
        return true;
      }
      return false;
    }

    const legacy = path.join(app.getPath('appData'), LEGACY_NAME);
    if (path.resolve(legacy) === path.resolve(userDataDir) || !fs.existsSync(legacy)) return false;
    if (PROFILE_STORAGE.some((entry) => fs.existsSync(path.join(userDataDir, entry)))) return false;

    let copied = false;
    for (const entry of PROFILE_STORAGE) {
      const from = path.join(legacy, entry);
      if (fs.existsSync(from)) {
        copy(from, path.join(userDataDir, entry));
        copied = true;
      }
    }
    return copied;
  } catch (error) {
    console.error('The previous app data could not be copied:', error);
    return false;
  }
}

/** Answer to BLANK_PATH at either origin. */
function blankResponse() {
  return new Response('<!doctype html><title></title>', { headers: { 'Content-Type': 'text/html' } });
}

async function openBlank(scheme, host) {
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await window.loadURL(`${scheme}://${host}${BLANK_PATH}`);
  return window;
}

const READ_SCRIPT = `(async () => {
  const storage = Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]));
  const fonts = await new Promise((resolve) => {
    const request = indexedDB.open(${JSON.stringify(FONT_DATABASE)});
    request.onerror = () => resolve([]);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(${JSON.stringify(FONT_STORE)})) { db.close(); resolve([]); return; }
      const store = db.transaction(${JSON.stringify(FONT_STORE)}).objectStore(${JSON.stringify(FONT_STORE)});
      const keys = store.getAllKeys();
      const values = store.getAll();
      values.onsuccess = () => {
        db.close();
        resolve(keys.result.map((key, index) => {
          const bytes = new Uint8Array(values.result[index]);
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          return [key, btoa(binary)];
        }));
      };
      values.onerror = () => { db.close(); resolve([]); };
    };
  });
  return { storage, fonts };
})()`;

const writeScript = (data) => `(async () => {
  const data = ${JSON.stringify(data)};
  for (const [key, value] of Object.entries(data.storage)) {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }
  if (data.fonts.length) {
    await new Promise((resolve) => {
      const request = indexedDB.open(${JSON.stringify(FONT_DATABASE)}, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(${JSON.stringify(FONT_STORE)});
      request.onerror = () => resolve();
      request.onsuccess = () => {
        const db = request.result;
        const transaction = db.transaction(${JSON.stringify(FONT_STORE)}, 'readwrite');
        const store = transaction.objectStore(${JSON.stringify(FONT_STORE)});
        for (const [key, base64] of data.fonts) {
          const binary = atob(base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          store.put(bytes.buffer, key);
        }
        transaction.oncomplete = transaction.onerror = transaction.onabort = () => { db.close(); resolve(); };
      };
    });
  }
  return Object.keys(data.storage).length;
})()`;

/**
 * After the app protocol is registered, before the first window: moves the
 * old origin's localStorage and fonts to the new origin. Returns a function
 * that closes the hidden windows: call it after the first window is open, as
 * closing the last window quits the app on Windows and Linux.
 */
async function moveLegacyOrigin({ scheme, host, userDataDir }) {
  const marker = path.join(userDataDir, ORIGIN_MARKER);
  if (fs.existsSync(marker)) return () => {};

  let legacyWindow;
  let window;
  try {
    legacyWindow = await openBlank(scheme, LEGACY_APP_HOST);
    const data = await legacyWindow.webContents.executeJavaScript(READ_SCRIPT);
    if (Object.keys(data.storage).length || data.fonts.length) {
      window = await openBlank(scheme, host);
      const moved = await window.webContents.executeJavaScript(writeScript(data));
      console.log(`Took over ${moved} settings and ${data.fonts.length} fonts from Tiger Database Studio.`);
    }
    fs.writeFileSync(marker, new Date().toISOString());
  } catch (error) {
    console.error('The previous app settings could not be moved:', error);
  }
  return () => {
    legacyWindow?.destroy();
    window?.destroy();
  };
}

module.exports = {
  LEGACY_APP_HOST,
  takeOverLegacyFolders,
  blankResponse,
  moveLegacyOrigin,
  BLANK_PATH,
};
