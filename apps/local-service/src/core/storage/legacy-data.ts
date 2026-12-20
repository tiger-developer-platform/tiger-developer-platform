import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Folders of the desktop app's browser profile, which can share the data folder
 * (Windows, macOS). The desktop app moves its own profile; the service skips them.
 */
const BROWSER_PROFILE_ENTRIES = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'blob_storage',
  'Network',
  'Shared Dictionary',
  'SharedStorage',
  'Crashpad',
  'WebStorage',
]);

/**
 * Copies the data of the app's previous name (Tiger Database Studio) into the
 * new data folder once: when the new folder has no database yet and the old one
 * has. The old folder is left as it was. Returns whether anything was copied.
 */
export function takeOverLegacyData(directory: string, legacyDirectory: string): boolean {
  if (path.resolve(directory) === path.resolve(legacyDirectory)) return false;
  if (fs.existsSync(path.join(directory, 'studio.sqlite'))) return false;
  if (!fs.existsSync(path.join(legacyDirectory, 'studio.sqlite'))) return false;

  fs.mkdirSync(directory, { recursive: true });
  for (const entry of fs.readdirSync(legacyDirectory)) {
    if (BROWSER_PROFILE_ENTRIES.has(entry)) continue;
    const target = path.join(directory, entry);
    if (fs.existsSync(target)) continue;
    fs.cpSync(path.join(legacyDirectory, entry), target, { recursive: true, errorOnExist: false, force: false });
  }
  return true;
}
