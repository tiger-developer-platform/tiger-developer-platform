import type { DatabaseType, MigrationColumn, MigrationDefinition, MigrationRun, MigrationUpdate } from '@tiger-developer-platform/contracts';
import Database from 'better-sqlite3';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { migrations } from '../../core/storage/migrations';
import type { StorageService } from '../../core/storage/storage.service';
import type { ConnectionProfile, ConnectionsService } from '../database/connections/connections.service';
import type { ConnectionContextService } from '../database/drivers/connection-context.service';
import { mssqlDialect, mysqlDialect, oracleDialect, postgresDialect } from '../database/drivers/sql-dialects';
import { SqliteDriver } from '../database/drivers/sqlite.driver';
import type { CatalogColumn, Endpoint } from './catalog';
import { MigrationFilesService } from './files.service';
import { MigrationMappingsService } from './mappings.service';
import { MigrationPlannerService } from './planner.service';
import { MigrationRunsService } from './runs.service';
import { planUpdate, sourceRows, updateStatements } from './update-sql';
import { MigrationUpdatesService } from './updates.service';

jest.mock('node:crypto', () => {
  const actual = jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return { ...actual, randomUUID: jest.fn(actual.randomUUID) };
});

const UPDATE: MigrationUpdate = { targetWhere: '', duplicates: 'stop', orderBy: null, orderType: '', skipSame: true, keepOld: false, rowsPerPart: 1000 };

const column = (source: string, target: string, type: string, more: Partial<MigrationColumn> = {}): MigrationColumn => ({
  source, expression: null, sourceType: type, target, targetType: type, nullable: true, key: false, include: true, ...more,
});

describe('Update migration', () => {
  let folder: string;
  let driver: SqliteDriver;
  let app: Database.Database;
  let runs: MigrationRunsService;
  let updates: MigrationUpdatesService;
  let connections: ConnectionsService;

  const file = (name: string) => path.join(folder, `${name}.db`);
  const profile = (id: string) => ({ id, name: id, type: 'sqlite', database: file(id), options_json: '{}' }) as unknown as ConnectionProfile;
  const on = <T>(name: string, work: (database: Database.Database) => T): T => {
    const database = new Database(file(name));
    try {
      return work(database);
    } finally {
      database.close();
    }
  };
  const all = (text: string, name = 'shop') => on(name, (database) => database.prepare(text).all());
  const exec = (text: string, name = 'shop') => on(name, (database) => database.exec(text));
  const one = (text: string, name = 'shop') => Object.values(all(text, name)[0] as object)[0] as number;

  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-update-'));
    driver = new SqliteDriver();
    app = new Database(':memory:');
    for (const { version, up } of migrations) if ([24, 25, 26].includes(version)) app.exec(up);
    const planner = new MigrationPlannerService({ resolve: async (id: string) => ({ connection: profile(id), password: null, driver }) } as unknown as ConnectionContextService);
    connections = { findOne: profile, findAll: () => ['shop', 'other'].map(profile) } as unknown as ConnectionsService;
    updates = new MigrationUpdatesService(planner);
    runs = new MigrationRunsService({ getDatabase: () => app } as unknown as StorageService, planner, connections, updates);
    const entry = `CREATE TABLE entry (id INTEGER PRIMARY KEY, ref BIGINT, status VARCHAR(30));
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
      INSERT INTO entry SELECT i, 202112010000000000 + i, CASE WHEN i % 2 THEN 'OPEN' ELSE 'CLOSED' END FROM n;`;
    exec(entry);
    exec(entry, 'other');
    // Two subjects per policy; the last 1000 have none.
    exec(`CREATE TABLE subject (id INTEGER PRIMARY KEY, entry_id BIGINT, parent_ref BIGINT, status VARCHAR(30));
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 7000)
      INSERT INTO subject SELECT i, NULL, 202112010000000000 + (i + 1) / 2, 'NEW' FROM n;`);
  });

  afterEach(async () => {
    await driver.releaseAll();
    app.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const define = (update: Partial<MigrationUpdate> = {}, from = 'shop', columns = [column('ref', 'parent_ref', 'BIGINT', { match: true }), column('id', 'entry_id', 'BIGINT')], where = ''): MigrationDefinition => ({
    name: 'Policy ids',
    source: { connectionId: from, schema: 'main' },
    target: { connectionId: 'shop', schema: 'main' },
    tables: [{ id: '0', source: 'entry', query: null, where, target: 'subject', action: 'append', columns, ddl: null, after: [] }],
    options: { writeMode: 'insert', parallel: 2, batchRows: 500, rowsPerSecond: 0, maxErrors: 0, trimChar: true, verify: true, readUncommitted: false },
    update: { ...UPDATE, ...update },
  });
  const ended = async (id: string): Promise<MigrationRun> => {
    for (;;) {
      const run = runs.get(id);
      if (run.finishedAt) return run;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const run = async (definition: MigrationDefinition) => ended((await runs.start(definition)).id);
  const RIGHT = 'SELECT COUNT(*) FROM subject WHERE entry_id = (id + 1) / 2 AND id <= 6000';
  const tables = () => all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((row) => (row as { name: string }).name);

  it.each([['shop', 'inside'], ['other', 'work']])('writes the ids of the matching rows, from %s', async (from, method) => {
    const definition = define({}, from);
    const preview = await updates.preview(definition, true);
    expect(preview).toMatchObject({ method, match: ['parent_ref'], set: ['entry_id'], counts: { source: 3000, duplicates: 0, matched: from === 'shop' ? 6000 : null, changes: from === 'shop' ? 6000 : null } });
    expect(preview.rows).toContainEqual({ key: '1', match: ['202112010000000001'], before: [null], after: ['1'] });
    const result = await run(definition);
    expect(result).toMatchObject({ kind: 'update', status: 'done', rows: 6000, problem: null });
    expect(result.progress[0]).toMatchObject({ method, written: 6000, fraction: 1, warnings: [] });
    expect(one(RIGHT)).toBe(6000);
    expect(one('SELECT COUNT(*) FROM subject WHERE entry_id IS NOT NULL')).toBe(6000);
    // The work table is gone.
    expect(tables()).toEqual(['entry', 'subject']);
    // What has the value already is left alone.
    const again = await run(definition);
    expect(again.rows).toBe(0);
    expect(again.progress[0].warnings[0]).toContain('No row was changed');
  });

  it('updates only the rows of the conditions', async () => {
    exec('UPDATE subject SET entry_id = 5 WHERE id <= 10');
    const columns = [column('ref', 'parent_ref', 'BIGINT', { match: true }), column('id', 'entry_id', 'BIGINT', { onlyEmpty: true }), { ...column('status', 'status', 'VARCHAR(30)'), fixed: "LINK'ED" }];
    const result = await run(define({ targetWhere: 'T.id <= 100 -- the first' }, 'shop', columns, "status = 'OPEN'"));
    // Of the first 100 every other policy, without the first 10 rows.
    expect(result).toMatchObject({ status: 'done', rows: 44 });
    expect(one("SELECT COUNT(*) FROM subject WHERE status = 'LINK''ED' AND entry_id = parent_ref - 202112010000000000 AND id BETWEEN 11 AND 100")).toBe(44);
    expect(one('SELECT COUNT(*) FROM subject WHERE entry_id = 5 AND id <= 10')).toBe(10);
  });

  it('writes the values of rules', async () => {
    const rule = { cases: [{ match: 'all' as const, conditions: [{ column: 'status', columnType: 'VARCHAR(30)', operator: 'eq' as const, value: 'OPEN', to: '' }], value: { kind: 'value' as const, value: 'active', columnType: '' } }], otherwise: { kind: 'column' as const, value: 'status', columnType: 'VARCHAR(30)' } };
    const ruled = { ...column('status', 'status', 'VARCHAR(30)'), source: null, rule };
    const definition = define({}, 'shop', [column('ref', 'parent_ref', 'BIGINT', { match: true }), ruled]);
    // The service works rules out, so the rows take the way over the work table.
    expect(await updates.preview(definition, true)).toMatchObject({ method: 'work', reason: 'status has a rule.', counts: { source: 3000, duplicates: 0 } });
    expect(await run(definition)).toMatchObject({ status: 'done', rows: 6000 });
    expect(all('SELECT status, COUNT(*) AS n FROM subject GROUP BY status ORDER BY status')).toEqual([{ status: 'CLOSED', n: 3000 }, { status: 'NEW', n: 1000 }, { status: 'active', n: 3000 }]);
    await expect(updates.check(define({}, 'shop', [{ ...ruled, target: 'parent_ref', match: true }, column('id', 'entry_id', 'BIGINT')]))).rejects.toThrow('a rule cannot find rows');
  });

  it('does not guess between duplicates', async () => {
    exec('INSERT INTO entry VALUES (9001, 202112010000000001, NULL), (9002, 202112010000000002, NULL)');
    const stopped = await run(define());
    expect(stopped).toMatchObject({ status: 'failed', rows: 0 });
    expect(stopped.problem).toContain('202112010000000001 (2 rows)');
    expect((await updates.preview(define(), true)).counts).toMatchObject({ duplicates: 2 });
    expect(await run(define({ duplicates: 'skip' }))).toMatchObject({ rows: 5996 });
    await run(define({ duplicates: 'highest', orderBy: 'id', orderType: 'INTEGER' }));
    expect(all('SELECT entry_id FROM subject WHERE id < 6')).toEqual([9001, 9001, 9002, 9002, 3].map((entry_id) => ({ entry_id })));
    await run(define({ duplicates: 'lowest', orderBy: 'id', orderType: 'INTEGER' }, 'shop'));
    expect(one(RIGHT)).toBe(6000);
  });

  it('puts the old values back', async () => {
    exec('UPDATE subject SET entry_id = -id WHERE id % 3 = 0');
    const before = all('SELECT * FROM subject');
    const first = await run(define({ keepOld: true }));
    expect(first.oldValues).toMatch(/^TDP_OLD_/);
    expect(one(`SELECT COUNT(*) FROM ${first.oldValues}`)).toBe(6000);
    expect(one(RIGHT)).toBe(6000);
    const undone = await ended((await runs.undo(first.id)).id);
    expect(undone).toMatchObject({ name: 'Undo: Policy ids', status: 'done', rows: 6000 });
    expect(all('SELECT * FROM subject')).toEqual(before);
    expect((await runs.dropOldValues(first.id)).oldValues).toBeNull();
    expect(tables()).toEqual(['entry', 'subject']);
    await expect(runs.undo(first.id)).rejects.toThrow('kept no old values');
  });

  it('leaves tables alone that have the names it would use', async () => {
    // The names of the work table's columns, so that rows could be written into it.
    exec('CREATE TABLE TDP_WORK_ABCDEF01 (k1 BIGINT, v1 BIGINT); INSERT INTO TDP_WORK_ABCDEF01 VALUES (1, 2); CREATE TABLE TDP_OLD_ABCDEF01 (id INTEGER); INSERT INTO TDP_OLD_ABCDEF01 VALUES (3)');
    const mine = () => [all('SELECT * FROM TDP_WORK_ABCDEF01'), all('SELECT * FROM TDP_OLD_ABCDEF01')];
    const before = mine();
    jest.mocked(crypto.randomUUID).mockReturnValueOnce('abcdef01-0000-4000-8000-000000000000');
    const result = await run(define({ keepOld: true }, 'other'));
    expect(result).toMatchObject({ status: 'done', rows: 6000, oldValues: 'TDP_OLD_ABCDEF01_2' });
    expect(result.progress[0].method).toBe('work');
    expect(one(RIGHT)).toBe(6000);
    expect(mine()).toEqual(before);
    await runs.dropOldValues(result.id);
    runs.delete(result.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mine()).toEqual(before);
    expect(tables()).toEqual(['TDP_OLD_ABCDEF01', 'TDP_WORK_ABCDEF01', 'entry', 'subject']);
  });

  it('goes on with the parts that are left', async () => {
    const { id } = await runs.start(define({ keepOld: true }));
    runs.stop(id);
    const stopped = await ended(id);
    expect(stopped.status).toBe('stopped');
    expect(one('SELECT COUNT(*) FROM subject WHERE entry_id IS NOT NULL')).toBe(stopped.rows);
    await runs.resume(id);
    expect(await ended(id)).toMatchObject({ status: 'done', rows: 6000 });
    expect(one(RIGHT)).toBe(6000);
  });

  it('refuses what cannot be right', async () => {
    const [match, set] = define().tables[0].columns;
    const refused = (columns: MigrationColumn[], update: Partial<MigrationUpdate> = {}) => expect(runs.start(define(update, 'shop', columns))).rejects;
    await refused([set]).toThrow('find the rows');
    await refused([match]).toThrow('columns to update');
    await refused([match, set], { targetWhere: '1 = 1; DELETE FROM subject' }).toThrow('more than one statement');
    await refused([match, set], { duplicates: 'highest' }).toThrow('decides between duplicates');
    await refused([match, column('id', 'id', 'INTEGER')], { keepOld: true }).toThrow('primary key');
    expect(one('SELECT COUNT(*) FROM subject WHERE entry_id IS NOT NULL')).toBe(0);
  });

  it('takes runs and mappings to another computer', async () => {
    const mappings = new MigrationMappingsService({ getDatabase: () => app } as unknown as StorageService, connections);
    const files = new MigrationFilesService(connections, mappings, runs);
    const { id } = await run(define());
    const mapping = mappings.save(define());
    expect(mapping.kind).toBe('update');
    const exported = files.export([id], [mapping.id]);
    expect(exported.connections).toEqual([{ id: 'shop', name: 'shop', type: 'sqlite' }]);
    // On the other computer the connection has another id, but the same name.
    const made = JSON.parse(JSON.stringify(exported).replace(/"(connectionId|id)":"shop"/g, '"$1":"0b1d7a52-8c1e-4b0e-9a53-3f0f6f1f7a11"')) as Record<string, unknown>;
    runs.delete(id);
    expect(files.import(made)).toEqual({ mappings: 1, runs: 1, skipped: 0, missing: [] });
    expect(runs.get(id)).toMatchObject({ imported: true, status: 'done', rows: 6000, kind: 'update', definition: define(), progress: [{ written: 6000 }] });
    await expect(runs.resume(id)).rejects.toThrow('came from a file');
    expect(mappings.list().map(({ name }) => name)).toEqual(['Policy ids', 'Policy ids (2)']);
    expect(files.import({ ...made, connections: [] })).toMatchObject({ runs: 0, skipped: 1, missing: ['a connection without a name'] });
    expect(() => files.import({ ...made, mappings: [{ name: 'x', definition: { source: 1 } }] })).toThrow('damaged');
    expect(() => files.import({ format: 'other' })).toThrow('not a file');
  });

  it('writes the statement of each database', () => {
    const statement = (type: DatabaseType, dialect: typeof oracleDialect) => {
      const side = { connection: { id: 'a', type }, driver: { dialect }, schema: 'O' } as unknown as Endpoint;
      const existing = ['ID', 'REF', 'ENTRY'].map((name) => ({ name, dataType: 'NUMERIC(18,0)', nullable: true, isPrimaryKey: name === 'ID' }) as CatalogColumn);
      const definition = { ...define({ targetWhere: 'T.X = 1' }), tables: [{ ...define().tables[0], source: 'E', target: 'S', columns: [column('R', 'REF', 'NUMERIC(18,0)', { match: true }), column('ID', 'ENTRY', 'NUMERIC(18,0)', { onlyEmpty: true })] }] };
      const plan = planUpdate(side, side, definition, existing);
      expect(plan.reason).toBeNull();
      plan.update = { ...plan.update, skipSame: false };
      return updateStatements(side, definition.tables[0], plan, sourceRows(side, side, definition.tables[0], plan)).update({ expression: 'T.ID', range: { from: '1', to: '9' } }).replace(/\n/g, '');
    };
    const rows = '(SELECT T."R" AS k1, T."ID" AS v1 FROM "O"."E" T) S';
    expect(statement('oracle', oracleDialect)).toBe(`MERGE INTO "O"."S" T USING ${rows} ON (T."REF" = S.k1 AND T.ID >= 1 AND T.ID < 9) WHEN MATCHED THEN UPDATE SET T."ENTRY" = S.v1 WHERE (T.X = 1) AND T."ENTRY" IS NULL`);
    expect(statement('db2i', oracleDialect)).toBe(`MERGE INTO "O"."S" T USING ${rows} ON (T."REF" = S.k1 AND T.ID >= 1 AND T.ID < 9) WHEN MATCHED AND (T.X = 1) AND T."ENTRY" IS NULL THEN UPDATE SET "ENTRY" = S.v1`);
    expect(statement('postgresql', postgresDialect)).toBe(`UPDATE "O"."S" AS T SET "ENTRY" = S.v1 FROM ${rows} WHERE T."REF" = S.k1 AND T.ID >= 1 AND T.ID < 9 AND (T.X = 1) AND T."ENTRY" IS NULL`);
    // MySQL searches row by row unless the source is a result of its own.
    expect(statement('mysql', mysqlDialect)).toContain('LIMIT 18446744073709551615) S ON');
    expect(statement('mysql', mysqlDialect)).toContain('T.`REF` = S.k1 SET T.`ENTRY` = S.v1 WHERE T.ID >= 1');
    expect(statement('mssql', mssqlDialect)).toMatch(/^UPDATE T SET \[ENTRY\] = S\.v1 FROM \[O\]\.\[S\] T JOIN .* ON T\.\[REF\] = S\.k1 WHERE T\.ID >= 1/);
  });
});
