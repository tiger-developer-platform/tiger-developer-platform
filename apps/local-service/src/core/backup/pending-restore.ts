import { Logger } from '@nestjs/common';
import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as path from 'node:path';

import type { CredentialService } from '../credentials/credential.service';

/*
 * A restore replaces the database, which the running service has open. It is
 * prepared while the app runs and made when the service starts, before the
 * database is opened. The data it replaces is kept next to it.
 */

const DATABASE = 'studio.sqlite';
/** The restore to make; written last, so a half-prepared one is never made. */
const MARKER = 'restore.json';
const PENDING_DATABASE = 'restore.sqlite';
const PENDING_FILES = 'restore-files';
const RESULT = 'restore-result.json';
const PREVIOUS = 'before-restore';
/** Credential store entries waiting for the restore. */
export const PENDING_SECRETS = 'restore-pending-';

interface Marker {
  /** Names the copy of the replaced data. */
  stamp: string;
  accounts: string[];
  /** The secrets are read from the entries that start with this. */
  prefix: string;
  /** UI settings to apply after it. */
  settings: Record<string, unknown> | null;
  /** UI settings of the data that is replaced. */
  previousSettings: Record<string, unknown>;
}

export interface RestoreResult {
  ok: boolean;
  message: string | null;
  at: string;
  settings: Record<string, unknown> | null;
  /** Name of the copy of the data that was replaced. */
  previous: string | null;
}

interface Previous {
  at: string;
  accounts: string[];
  settings: Record<string, unknown>;
}

type Secrets = Pick<CredentialService, 'getSecret' | 'saveSecret' | 'deleteSecret'>;

const readJson = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
};

const writeJson = (file: string, value: unknown) => {
  fs.writeFileSync(`${file}.part`, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(`${file}.part`, file);
};

const secretPrefix = (stamp: string) => `${PREVIOUS}-${stamp}-`;
const STAMP = /^\d{8}-\d{6}$/;

export const isRestorePending = (directory: string) => fs.existsSync(path.join(directory, MARKER));

export const restoreResult = (directory: string) => readJson<RestoreResult>(path.join(directory, RESULT));

export const clearRestoreResult = (directory: string) => fs.rmSync(path.join(directory, RESULT), { force: true });

/** Prepares a restore: takes over the database and files extracted from a backup. */
export function stageRestore(
  directory: string,
  secrets: Secrets,
  source: { database: string; files: string | null; secrets: Record<string, string>; settings: Record<string, unknown> | null; previousSettings: Record<string, unknown> },
): void {
  cancelRestore(directory, secrets);
  const accounts = Object.keys(source.secrets).filter((account) => source.secrets[account]);
  for (const account of accounts) secrets.saveSecret(`${PENDING_SECRETS}${account}`, source.secrets[account]);
  fs.renameSync(source.database, path.join(directory, PENDING_DATABASE));
  if (source.files && fs.existsSync(source.files)) fs.renameSync(source.files, path.join(directory, PENDING_FILES));
  writeJson(path.join(directory, MARKER), { stamp: newStamp(directory), accounts, prefix: PENDING_SECRETS, settings: source.settings, previousSettings: source.previousSettings } satisfies Marker);
}

/** Copies of replaced data, newest first. */
export function previousData(directory: string): Array<{ stamp: string; at: string }> {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory)
    .flatMap((name) => {
      const stamp = name.startsWith(`${PREVIOUS}-`) && name.endsWith('.json') ? name.slice(PREVIOUS.length + 1, -5) : '';
      if (!STAMP.test(stamp) || !fs.existsSync(path.join(directory, `${PREVIOUS}-${stamp}.sqlite`))) return [];
      return [{ stamp, at: readJson<Previous>(path.join(directory, name))?.at ?? '' }];
    })
    .sort((a, b) => b.stamp.localeCompare(a.stamp));
}

/** Prepares going back to the data an earlier restore replaced; false when there is no such copy. */
export function stagePrevious(directory: string, secrets: Secrets, stamp: string, previousSettings: Record<string, unknown>): boolean {
  if (!STAMP.test(stamp)) return false;
  const copy = path.join(directory, `${PREVIOUS}-${stamp}.sqlite`);
  const previous = readJson<Previous>(path.join(directory, `${PREVIOUS}-${stamp}.json`));
  if (!previous || !fs.existsSync(copy)) return false;
  cancelRestore(directory, secrets);
  fs.copyFileSync(copy, path.join(directory, PENDING_DATABASE));
  writeJson(path.join(directory, MARKER), { stamp: newStamp(directory), accounts: previous.accounts, prefix: secretPrefix(stamp), settings: previous.settings, previousSettings } satisfies Marker);
  return true;
}

export function cancelRestore(directory: string, secrets: Secrets): void {
  const marker = readJson<Marker>(path.join(directory, MARKER));
  fs.rmSync(path.join(directory, MARKER), { force: true });
  cleanUp(directory, secrets, marker);
}

function newStamp(directory: string): string {
  for (let time = Date.now(); ; time += 1000) {
    const stamp = new Date(time).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    if (!fs.existsSync(path.join(directory, `${PREVIOUS}-${stamp}.sqlite`))) return stamp;
  }
}

function cleanUp(directory: string, secrets: Secrets, marker: Marker | null) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(path.join(directory, PENDING_DATABASE + suffix), { force: true });
  fs.rmSync(path.join(directory, PENDING_FILES), { recursive: true, force: true });
  if (marker?.prefix !== PENDING_SECRETS) return;
  for (const account of marker.accounts) secrets.deleteSecret(PENDING_SECRETS + account);
}

/**
 * Makes the restore that was prepared, if there is one. When a step fails the
 * data stays as it was. A restore interrupted halfway is taken up again at
 * the next start.
 */
export function applyPendingRestore(directory: string, credentials: () => Secrets): void {
  const markerFile = path.join(directory, MARKER);
  if (!fs.existsSync(markerFile)) return;
  const logger = new Logger('Restore');
  const marker = readJson<Marker>(markerFile);
  const secrets = credentials();
  const database = path.join(directory, DATABASE);
  const pending = path.join(directory, PENDING_DATABASE);
  let copy: string | null = null;
  const finish = (ok: boolean, message: string | null) => {
    writeJson(path.join(directory, RESULT), { ok, message, at: new Date().toISOString(), settings: ok ? (marker?.settings ?? null) : null, previous: copy } satisfies RestoreResult);
    fs.rmSync(markerFile, { force: true });
    try {
      cleanUp(directory, secrets, marker);
    } catch (error) {
      logger.warn(`What was left of the restore could not be removed: ${String(error)}`);
    }
  };
  if (!marker || !STAMP.test(marker.stamp) || !Array.isArray(marker.accounts)) return finish(false, 'The prepared restore could not be read.');

  const previous = path.join(directory, `${PREVIOUS}-${marker.stamp}.sqlite`);
  const kept = secretPrefix(marker.stamp);
  try {
    if (fs.existsSync(pending)) {
      if (fs.existsSync(database) && !fs.existsSync(previous)) {
        for (const account of marker.accounts) {
          const secret = secrets.getSecret(account);
          if (secret) secrets.saveSecret(kept + account, secret);
        }
        const current = new Database(database);
        try {
          fs.rmSync(`${previous}.part`, { force: true });
          // Includes what is still in the write-ahead log.
          current.prepare('VACUUM INTO ?').run(`${previous}.part`);
        } finally {
          current.close();
        }
        writeJson(previous.replace(/sqlite$/, 'json'), { at: new Date().toISOString(), accounts: marker.accounts, settings: marker.previousSettings } satisfies Previous);
        fs.renameSync(`${previous}.part`, previous);
      }
      for (const account of marker.accounts) {
        const secret = secrets.getSecret(marker.prefix + account);
        if (secret) secrets.saveSecret(account, secret);
      }
      const files = path.join(directory, PENDING_FILES);
      if (fs.existsSync(files)) fs.cpSync(files, directory, { recursive: true });
      for (const suffix of ['-wal', '-shm']) fs.rmSync(database + suffix, { force: true });
      fs.renameSync(pending, database);
    }
    if (fs.existsSync(previous)) copy = path.basename(previous);
    finish(true, null);
    logger.log(`Backup restored.${copy ? ` The data before it is in ${previous}.` : ''}`);
  } catch (error) {
    logger.error(`The backup could not be restored: ${String(error)}`);
    // The entries that were already replaced belong to the data that stays.
    for (const account of marker.accounts) {
      try {
        const secret = secrets.getSecret(kept + account);
        if (secret) secrets.saveSecret(account, secret);
      } catch {
        // The store that failed above.
      }
    }
    finish(false, error instanceof Error ? error.message : String(error));
  }
}
