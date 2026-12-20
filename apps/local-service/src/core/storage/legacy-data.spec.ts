import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { takeOverLegacyData } from './legacy-data';

describe('takeOverLegacyData', () => {
  let root: string;
  let legacy: string;
  let current: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-legacy-'));
    legacy = path.join(root, 'Tiger Database Studio');
    current = path.join(root, 'Tiger Developer Platform');
    fs.mkdirSync(path.join(legacy, 'drivers'), { recursive: true });
    fs.mkdirSync(path.join(legacy, 'Code Cache'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'studio.sqlite'), 'db');
    fs.writeFileSync(path.join(legacy, 'studio.sqlite-wal'), 'wal');
    fs.writeFileSync(path.join(legacy, 'drivers', 'oracle.jar'), 'jar');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('copies the old data once and leaves the old folder in place', () => {
    expect(takeOverLegacyData(current, legacy)).toBe(true);
    expect(fs.readFileSync(path.join(current, 'studio.sqlite'), 'utf8')).toBe('db');
    expect(fs.readFileSync(path.join(current, 'studio.sqlite-wal'), 'utf8')).toBe('wal');
    expect(fs.readFileSync(path.join(current, 'drivers', 'oracle.jar'), 'utf8')).toBe('jar');
    // Browser profile folders are the desktop app's to move.
    expect(fs.existsSync(path.join(current, 'Code Cache'))).toBe(false);
    expect(fs.existsSync(path.join(legacy, 'studio.sqlite'))).toBe(true);

    fs.writeFileSync(path.join(legacy, 'studio.sqlite'), 'changed later');
    expect(takeOverLegacyData(current, legacy)).toBe(false);
    expect(fs.readFileSync(path.join(current, 'studio.sqlite'), 'utf8')).toBe('db');
  });

  it('does nothing without old data', () => {
    fs.rmSync(legacy, { recursive: true });
    expect(takeOverLegacyData(current, legacy)).toBe(false);
    expect(fs.existsSync(current)).toBe(false);
  });
});
