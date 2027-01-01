import type { DatabaseType, MigrationColumn, MigrationCondition, MigrationDefinition, MigrationOptions, MigrationRule, MigrationRuleValue, MigrationRun } from '@tiger-developer-platform/contracts';
import Database from 'better-sqlite3';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { StorageService } from '../../core/storage/storage.service';
import { migrations } from '../../core/storage/migrations';
import type { ConnectionProfile, ConnectionsService } from '../database/connections/connections.service';
import type { ConnectionContextService } from '../database/drivers/connection-context.service';
import { mssqlInsert } from '../database/drivers/bulk/mssql-bulk';
import { oracleInsert, oraclePlaceholder, oracleValue } from '../database/drivers/bulk/oracle-bulk';
import { copyText } from '../database/drivers/bulk/postgresql-bulk';
import { insertSql, type BulkAccess, type BulkTarget } from '../database/drivers/bulk/bulk';
import { db2iDialect, oracleDialect } from '../database/drivers/sql-dialects';
import { SqliteDriver } from '../database/drivers/sqlite.driver';
import * as catalog from './catalog';
import type { Endpoint } from './catalog';
import { MigrationFilesService } from './files.service';
import { MigrationMappingsService } from './mappings.service';
import { MigrationPlannerService } from './planner.service';
import { MigrationRunsService } from './runs.service';
import { copyOrder, lookupKey } from './lookups';
import { caseSql } from './rules';
import { newStats, RunMonitor } from './monitor';
import * as sequences from './sequences';
import { splitRange } from './table-copy';
import { fixedValue } from '../database/drivers/bulk/values';

const OPTIONS: MigrationOptions = { writeMode: 'insert', parallel: 2, batchRows: 1000, rowsPerSecond: 0, maxErrors: 0, trimChar: true, verify: true, readUncommitted: false };

describe('Migration', () => {
  let folder: string;
  let driver: SqliteDriver;
  let app: Database.Database;
  let planner: MigrationPlannerService;
  let runs: MigrationRunsService;
  let readOnly: boolean;

  const file = (name: string) => path.join(folder, `${name}.db`);
  const sql = <T = Record<string, unknown>>(name: string, text: string) => {
    const database = new Database(file(name));
    try {
      return database.prepare(text).all() as T[];
    } finally {
      database.close();
    }
  };
  const exec = (name: string, text: string) => {
    const database = new Database(file(name));
    database.exec(text);
    database.close();
  };
  const profile = (id: string) => ({ id, name: id, type: 'sqlite', database: file(id), options_json: JSON.stringify({ readOnly: id === 'target' && readOnly }) }) as unknown as ConnectionProfile;
  const newRuns = () =>
    new MigrationRunsService({ getDatabase: () => app } as unknown as StorageService, planner, { findOne: profile } as unknown as ConnectionsService);

  beforeEach(() => {
    readOnly = false;
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'tiger-migration-'));
    driver = new SqliteDriver();
    app = new Database(':memory:');
    for (const { version, up } of migrations) if ([24, 25, 26].includes(version)) app.exec(up);
    planner = new MigrationPlannerService({ resolve: async (id: string) => ({ connection: profile(id), password: null, driver }) } as unknown as ConnectionContextService);
    runs = newRuns();
    exec('target', 'CREATE TABLE other (x)');
    exec(
      'source',
      `CREATE TABLE cust (id INTEGER PRIMARY KEY, name VARCHAR(20) NOT NULL, code CHAR(5), amount DECIMAL(12,2), photo BLOB, city TEXT);
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120000)
       INSERT INTO cust SELECT i, 'Müşteri ' || i, 'A' || (i % 10) || '   ', i / 4.0, x'00ff', CASE WHEN i % 2 THEN 'İzmir' END FROM n;
       CREATE INDEX cust_city ON cust (city);`,
    );
  });

  afterEach(async () => {
    await driver.releaseAll();
    app.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const source = { connectionId: 'source', schema: 'main' };
  const target = { connectionId: 'target', schema: 'main' };

  const define = async (options: Partial<MigrationOptions> = {}, table: { source?: string; query?: string; target?: string } = { source: 'cust' }): Promise<MigrationDefinition> => {
    const [plan] = await planner.plan({ source, target, naming: 'target', tables: [table] });
    expect(plan.error).toBeNull();
    return { name: '', source, target, tables: [plan.table], options: { ...OPTIONS, ...options } };
  };

  const until = async (id: string, done: (run: MigrationRun) => boolean): Promise<MigrationRun> => {
    for (let run = runs.get(id); ; run = runs.get(id)) {
      if (done(run)) return run;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  const ended = (id: string) => until(id, (run) => run.finishedAt !== null);

  it('creates the table with its index and copies every row, in parts', async () => {
    const definition = await define();
    const run = await ended((await runs.start(definition)).id);
    expect(run.progress[0]).toMatchObject({ status: 'done', method: 'ranges', created: true, read: 120000, written: 120000, rejected: 0, sourceCount: 120000, targetCount: 120000, warnings: [], error: null });
    expect(run).toMatchObject({ status: 'done', rows: 120000, stats: { peakSource: 1, peakTarget: 1, retries: 0, rowsRead: 120000, rowsWritten: 120000 } });
    expect(run.stats!.batches).toBeGreaterThanOrEqual(120);
    expect(runs.get(run.id).activity).toBeNull();
    exec('source', `ATTACH '${file('target')}' AS t; CREATE TABLE lost AS SELECT id, name, rtrim(code), amount, photo, city FROM main.cust EXCEPT SELECT * FROM t.cust`);
    expect(sql('source', 'SELECT * FROM lost')).toEqual([]);
    expect(sql('target', "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cust'")).toHaveLength(1);
  });

  it('copies the rows of a condition, with a computed column', async () => {
    const definition = await define();
    const [table] = definition.tables;
    table.where = "city = 'İzmir' AND id <= 100 -- half";
    table.columns.find((column) => column.source === 'name')!.expression = "'No ' || T.id";
    expect(await planner.preview(source, target, table, true)).toMatchObject({ count: 50, columns: ['id', 'name', 'code', 'amount', 'photo', 'city'] });
    await ended((await runs.start(definition)).id);
    expect(sql('target', 'SELECT COUNT(*) AS n, MIN(name) AS first FROM cust')).toEqual([{ n: 50, first: 'No 1' }]);
  });

  const rule = (text: string, otherwise: MigrationRuleValue, ...conditions: Array<Partial<MigrationCondition>>): MigrationRule => ({
    cases: [{ match: 'all', conditions: conditions.map((item) => ({ column: 'code', columnType: 'CHAR(5)', operator: 'eq', value: '', to: '', ...item })), value: { kind: 'value', value: text, columnType: '' } }],
    otherwise,
  });

  it('maps the columns of a table that exists: other names, rules and fixed values', async () => {
    exec('target', 'CREATE TABLE people (id INTEGER PRIMARY KEY, v VARCHAR(20) NOT NULL, again TEXT, active BOOLEAN, town TEXT, origin CHAR(5) NOT NULL, twice INTEGER GENERATED ALWAYS AS (id * 2))');
    const definition = await define({}, { source: 'cust', target: 'people' });
    const [table] = definition.tables;
    // One entry per column that can be written; those of the same name are matched.
    expect(table.columns.map(({ target: name, source: from, include }) => [name, from, include])).toEqual([['id', 'id', true], ['v', null, false], ['again', null, false], ['active', null, false], ['town', null, false], ['origin', null, false]]);
    const set = (name: string, patch: Partial<MigrationColumn>) => Object.assign(table.columns.find((column) => column.target === name)!, { include: true, ...patch });
    set('v', { source: 'name', sourceType: 'VARCHAR(20)' });
    set('again', { source: 'name', sourceType: 'VARCHAR(20)' });
    set('active', { rule: rule('true', { kind: 'value', value: 'false', columnType: '' }, { operator: 'in', value: 'A1, A3' }) });
    set('town', { rule: rule('Ankara', { kind: 'column', value: 'city', columnType: 'TEXT' }, { column: 'id', columnType: 'INTEGER', operator: 'between', value: '1', to: '2' }) });
    set('origin', { fixed: 'AS400' });
    table.where = 'id <= 4';

    const preview = await planner.preview(source, target, table, false);
    expect(preview.inputs).toEqual([[], [], [], ['code'], ['id'], []]);
    expect(preview.rows[1]).toEqual(['2', 'Müşteri 2', 'Müşteri 2', expect.stringMatching(/false|0/), 'Ankara', 'AS400']);
    expect(preview.before[1][3]).toEqual(['A2   ']);

    expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'done', created: false, written: 4, error: null });
    expect(sql('target', 'SELECT * FROM people WHERE id > 1')).toEqual([
      { id: 2, v: 'Müşteri 2', again: 'Müşteri 2', active: 0, town: 'Ankara', origin: 'AS400', twice: 4 },
      { id: 3, v: 'Müşteri 3', again: 'Müşteri 3', active: 1, town: 'İzmir', origin: 'AS400', twice: 6 },
      { id: 4, v: 'Müşteri 4', again: 'Müşteri 4', active: 0, town: null, origin: 'AS400', twice: 8 },
    ]);
  });

  it('numbers the rows with a sequence of the target', async () => {
    exec('target', 'CREATE TABLE people (no INTEGER PRIMARY KEY, name TEXT NOT NULL); INSERT INTO people VALUES (1, \'old\')');
    const definition = await define({ writeMode: 'insert' }, { source: 'cust', target: 'people' });
    const [table] = definition.tables;
    table.action = 'empty';
    table.where = 'id <= 60000';
    Object.assign(table.columns.find((column) => column.target === 'no')!, { include: true, sequence: 'people_seq' });
    expect((await planner.check(source, target, table)).problem).toMatch(/no sequences/);
    // Nothing is emptied when it cannot work.
    expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'failed', error: expect.stringMatching(/no sequences/) });
    expect(sql('target', 'SELECT * FROM people')).toEqual([{ no: 1, name: 'old' }]);

    let last = 1000;
    jest.spyOn(sequences, 'sequenceProblem').mockResolvedValue(null);
    const taken = jest.spyOn(sequences, 'nextValues').mockImplementation(async (_, __, count) => Array.from({ length: count }, () => String(++last)));
    try {
      expect((await planner.preview(source, target, table, false)).rows[0]).toEqual(['next of people_seq', 'Müşteri 1']);
      expect(taken).not.toHaveBeenCalled();
      expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'done', method: 'ranges', written: 60000, error: null });
      expect(sql('target', 'SELECT COUNT(DISTINCT no) AS n, MIN(no) AS low, MAX(no) AS high, COUNT(DISTINCT name) AS names FROM people')).toEqual([{ n: 60000, low: 1001, high: 61000, names: 60000 }]);
      // New numbers do not tell which rows are there already.
      definition.options.writeMode = 'skip';
      table.action = 'append';
      expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'failed', written: 0, error: expect.stringMatching(/no key/) });
    } finally {
      jest.restoreAllMocks();
    }
  });

  describe('values of another table of the target', () => {
    const PARENTS = 'CREATE TABLE parent (id INTEGER PRIMARY KEY, ref CHAR(8)); CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER, name TEXT)';
    const lookup = { table: 'parent', match: 'ref', value: 'id', column: 'id', columnType: 'INTEGER', missing: 'reject' as const };
    const child = async (where: string, patch: object = {}, options: Partial<MigrationOptions> = {}) => {
      const definition = await define(options, { source: 'cust', target: 'child' });
      definition.tables[0].where = where;
      Object.assign(definition.tables[0].columns.find((column) => column.target === 'parent_id')!, { include: true, lookup: { ...lookup, ...patch } });
      return definition;
    };
    const copied = async (definition: MigrationDefinition) => (await ended((await runs.start(definition)).id)).progress[0];

    it('finds the new ID of the parent row by its old number, read at once or asked for by batch', async () => {
      // The reference is a padded text here and a number in the source.
      exec('target', `${PARENTS}; WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) INSERT INTO parent SELECT i + 900000, i || '   ' FROM n`);
      const definition = await child('id <= 5000');
      const preview = await planner.preview(source, target, definition.tables[0], false);
      expect([preview.columns, preview.rows[0], preview.inputs[1], preview.before[0][1]]).toEqual([['id', 'parent_id', 'name'], ['1', '900001', 'Müşteri 1'], ['id'], ['1']]);
      expect(await copied(definition)).toMatchObject({ status: 'done', written: 5000, rejected: 0, warnings: [] });
      const wrong = 'SELECT COUNT(*) AS n FROM child WHERE parent_id IS NOT id + 900000';
      expect(sql('target', wrong)).toEqual([{ n: 0 }]);

      const large = jest.spyOn(catalog, 'estimateRows').mockResolvedValue(9_000_000);
      try {
        expect((await planner.check(source, target, definition.tables[0])).warnings).toEqual([expect.stringMatching(/no index on ref/)]);
        definition.tables[0].action = 'empty';
        expect(await copied(definition)).toMatchObject({ status: 'done', written: 5000, rejected: 0 });
        expect(sql('target', wrong)).toEqual([{ n: 0 }]);
      } finally {
        large.mockRestore();
      }
    });

    it('rejects rows without a match, or leaves them empty and says so', async () => {
      exec('target', `${PARENTS}; INSERT INTO parent VALUES (11, '1'), (12, '2'), (22, '2'), (13, '3')`);
      const refused = await copied(await child('id <= 4', {}, { maxErrors: 10 }));
      expect(refused).toMatchObject({ status: 'done', written: 2, rejected: 2 });
      expect(refused.errors.map((error) => error.message)).toEqual(['parent_id: Several rows of parent have ref = 2, with different values of id', 'parent_id: No row of parent has ref = 4']);
      const empty = await copied(await child('id BETWEEN 5 AND 6', { missing: 'null' }));
      expect(empty).toMatchObject({ status: 'done', written: 2, warnings: ['parent_id: 2 rows have no match in parent and got NULL (id: 5, 6).'] });
      // A source without a value has no parent.
      expect(await copied(await child('id = 8', { column: 'city', columnType: 'TEXT' }))).toMatchObject({ status: 'done', written: 1, rejected: 0 });
      expect(sql('target', 'SELECT id, parent_id AS p FROM child ORDER BY id')).toEqual([{ id: 1, p: 11 }, { id: 3, p: 13 }, { id: 5, p: null }, { id: 6, p: null }, { id: 8, p: null }]);
    });

    it('copies the parents first, and not their children when that fails', async () => {
      exec('target', PARENTS);
      const definition = await child('id <= 100');
      const [parent] = (await define({}, { source: 'cust', target: 'parent' })).tables;
      Object.assign(parent.columns.find((column) => column.target === 'ref')!, { include: true, source: 'id', sourceType: 'INTEGER' });
      parent.where = 'id <= 100';
      definition.tables = [{ ...definition.tables[0], id: 'c' }, { ...parent, id: 'p' }];
      const both = await ended((await runs.start(definition)).id);
      expect(both.progress.map(({ status, written }) => [status, written])).toEqual([['done', 100], ['done', 100]]);
      // The same parents again: refused.
      definition.tables[0].action = 'empty';
      const again = await ended((await runs.start(definition)).id);
      expect(again.progress[0]).toMatchObject({ status: 'failed', resumable: true, error: expect.stringMatching(/parent was not copied completely/) });
      expect(sql('target', 'SELECT COUNT(*) AS n FROM child')).toEqual([{ n: 100 }]);
    });

    it('refuses what cannot work before the target is changed', async () => {
      exec('target', `${PARENTS}; INSERT INTO child VALUES (1, 1, 'old')`);
      const definition = await child('id <= 4', { table: 'gone' });
      definition.tables[0].action = 'empty';
      expect((await planner.check(source, target, definition.tables[0])).problem).toMatch(/gone was not found/);
      expect(await copied(definition)).toMatchObject({ status: 'failed', error: expect.stringMatching(/gone was not found/) });
      expect(sql('target', 'SELECT * FROM child')).toHaveLength(1);
      await expect(runs.start(await child('', { table: 'child' }))).rejects.toThrow(/being filled/);
      const table = (name: string, parent: string) => ({ target: name, columns: [{ include: true, lookup: { ...lookup, table: parent } }] }) as never;
      expect(copyOrder([table('a', 'b'), table('b', 'c'), table('c', 'x')])).toEqual([2, 1, 0]);
      expect(() => copyOrder([table('a', 'b'), table('b', 'a')])).toThrow(/looks up/);
    });

    it('compares numbers by value and texts without their padding', () => {
      const key = (value: string | number | null, kind: 'decimal' | 'char') => lookupKey(value, { kind });
      expect(['00123', '123.00', 123, '+123', ' 123 '].map((value) => key(value, 'decimal'))).toEqual(Array(5).fill('123'));
      expect(['-0', '-1.50', '.5', 'A1', '  ', null].map((value) => key(value, 'decimal'))).toEqual(['0', '-1.5', '0.5', 'A1', null, null]);
      expect(['00123  ', ' A', ''].map((value) => key(value, 'char'))).toEqual(['00123', ' A', null]);
    });
  });

  /** The target with other bulk access: SQLite itself has neither sequences nor a limit of sessions. */
  const withBulk = (change: (bulk: BulkAccess) => Partial<BulkAccess>, side: 'source' | 'target' = 'target') => {
    const real = planner.endpoint.bind(planner);
    return jest.spyOn(planner, 'endpoint').mockImplementation(async (endpoint) => {
      const found = await real(endpoint);
      const changed = endpoint.connectionId === (side === 'target' ? target : source).connectionId;
      return changed ? { ...found, bulk: { ...found.bulk, ...change(found.bulk) } } : found;
    });
  };

  it('lets the INSERT take the numbers where the database can', async () => {
    exec('target', 'CREATE TABLE people (no INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    const definition = await define({ writeMode: 'insert' }, { source: 'cust', target: 'people' });
    definition.tables[0].where = 'id <= 3000';
    Object.assign(definition.tables[0].columns.find((column) => column.target === 'no')!, { include: true, sequence: 'people_seq' });
    jest.spyOn(sequences, 'sequenceProblem').mockResolvedValue(null);
    const taken = jest.spyOn(sequences, 'nextValues');
    const values = new Set<unknown>();
    // Without a value for "no", SQLite numbers the row itself.
    withBulk((bulk) => ({
      nextValue: (sequence) => `${sequence}.NEXTVAL`,
      openWriter: (connection, password, to) => {
        values.add(to.columns.find((column) => column.name === 'no')!.value);
        return bulk.openWriter(connection, password, to);
      },
    }));
    try {
      expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'done', written: 3000, error: null });
      expect([...values]).toEqual(['"main"."people_seq".NEXTVAL']);
      expect(taken).not.toHaveBeenCalled();
      expect(sql('target', 'SELECT COUNT(*) AS n, COUNT(DISTINCT name) AS names FROM people')).toEqual([{ n: 3000, names: 3000 }]);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it.each([
    // One writer at most, and readers that take the place of a writer.
    ['reads in parts', {}, 1, 'done'],
    ['reads in one go', { query: true }, 2, 'done'],
    ['has no writer at all', {}, 0, 'failed'],
  ] as const)('goes on with fewer connections: %s', async (_, how, room, status) => {
    const definition = await define({ parallel: 4 });
    const [table] = definition.tables;
    if ('query' in how) Object.assign(table, { source: null, query: 'SELECT * FROM cust' });
    let writers = 0;
    withBulk((bulk) => ({
      parallelWrites: true,
      openWriter: async (...parameters) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (writers >= room) throw new Error('ORA-02391: exceeded simultaneous SESSIONS_PER_USER limit');
        writers++;
        const writer = await bulk.openWriter(...parameters);
        return { ...writer, write: (rows) => writer.write(rows), close: async () => (writers--, writer.close()) };
      },
    }));
    try {
      const run = await ended((await runs.start(definition)).id);
      expect(run.progress[0]).toMatchObject({ status, written: room ? 120000 : 0, rejected: 0 });
      if (room) {
        expect(run.progress[0]).toMatchObject({ read: 120000, sourceCount: 120000, targetCount: 120000, warnings: [expect.stringMatching(/^Fewer connections.*ORA-02391/)] });
        expect(run.stats!.peakTarget).toBeLessThanOrEqual(room);
      } else expect(run.progress[0].error).toMatch(/ORA-02391/);
    } finally {
      jest.restoreAllMocks();
    }
  });

  it('knows the columns the database numbers', async () => {
    exec('target', 'CREATE TABLE a (no INTEGER PRIMARY KEY, b INTEGER NOT NULL); CREATE TABLE c (x INTEGER, y INTEGER, PRIMARY KEY (x, y))');
    const plans = await planner.plan({ source, target, naming: 'target', tables: [{ source: 'cust', target: 'a' }, { source: 'cust', target: 'c' }] });
    expect(plans.map((plan) => plan.targetColumns.map((column) => [column.name, column.numbered, column.hasDefault]))).toEqual([[['no', true, true], ['b', false, false]], [['x', false, false], ['y', false, false]]]);
  });

  it('takes numbers of a sequence in every database', () => {
    const next = (type: Parameters<typeof sequences.nextValuesSql>[0]) => sequences.nextValuesSql(type, '"S"."Q"', 3);
    expect(next('postgresql')).toContain(`nextval('"S"."Q"')`);
    expect(next('oracle')).toBe('SELECT TO_CHAR("S"."Q".NEXTVAL) AS "value" FROM DUAL CONNECT BY LEVEL <= 3');
    expect(next('mssql')).toMatch(/NEXT VALUE FOR "S"."Q".*r\.n <= 3/);
    expect(next('db2i')).toMatch(/WHERE N < 3\) SELECT VARCHAR\(NEXT VALUE FOR "S"."Q"\)/);
    expect(next('mysql')).toBeNull();
  });

  it('refuses values that do not fit before anything is changed', async () => {
    const definition = await define();
    const [table] = definition.tables;
    table.columns[0].fixed = 'abc';
    expect(await planner.check(source, target, table)).toMatchObject({ problem: 'id: "abc" is not a whole number' });
    await expect(runs.start(definition)).rejects.toThrow('cust · id: "abc" is not a whole number');
    delete table.columns[0].fixed;
    table.columns[5].rule = rule('x', { kind: 'null', value: '', columnType: '' }, { column: 'id', columnType: 'INTEGER', value: '1 OR 1=1' });
    await expect(runs.start(definition)).rejects.toThrow('is not a number');
    expect(sql('target', "SELECT name FROM sqlite_master WHERE name = 'cust'")).toEqual([]);
  });

  it('creates the table first, and its indexes once the rows are in', async () => {
    const [plan] = await planner.plan({ source, target, naming: 'target', tables: [{ source: 'cust' }] });
    await planner.create(target, plan.table);
    const definition = await define();
    expect(definition.tables[0].after).toEqual([]);
    definition.tables[0].after = plan.table.after;
    definition.tables[0].where = 'id <= 10';
    expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'done', created: false, written: 10, warnings: [] });
    expect(sql('target', "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'cust'")).toHaveLength(1);

    const [again] = await planner.plan({ source, target, naming: 'target', tables: [{ source: 'cust', recreate: true }] });
    expect(again).toMatchObject({ exists: true, table: { action: 'recreate' } });
    expect(again.table.after).toHaveLength(1);
    readOnly = true;
    await expect(planner.create(target, plan.table)).rejects.toThrow('read-only');
  });

  it('keeps mappings by name', async () => {
    const mappings = new MigrationMappingsService({ getDatabase: () => app } as unknown as StorageService, { findOne: profile } as unknown as ConnectionsService);
    const definition = await define();
    expect(() => mappings.save(definition)).toThrow('name');
    const first = mappings.save({ ...definition, name: 'Customers' });
    const second = mappings.save({ ...definition, name: 'customers ', options: { ...OPTIONS, parallel: 7 } });
    expect(second.id).toBe(first.id);
    expect(mappings.list()).toEqual([expect.objectContaining({ name: 'customers', sourceType: 'sqlite', tables: 1 })]);
    expect(mappings.get(first.id).definition.options.parallel).toBe(7);
    // An update mapping of an earlier version is not shown, and keeps its definition when its name is used again.
    app.prepare("UPDATE migration_mappings SET kind = 'update'").run();
    expect(mappings.list()).toEqual([]);
    const third = mappings.save({ ...definition, name: 'Customers' });
    expect(mappings.list().map(({ id }) => id)).toEqual([third.id]);
    expect(app.prepare('SELECT COUNT(*) AS n FROM migration_mappings').get()).toEqual({ n: 2 });
    mappings.delete(third.id);
    expect(mappings.list()).toEqual([]);
  });

  it('copies within one SQLite file', async () => {
    const own = await define();
    const definition = { ...own, target: source, tables: [{ ...own.tables[0], target: 'copy', where: 'id <= 5000', after: [] }] };
    expect((await ended((await runs.start(definition)).id)).progress[0]).toMatchObject({ status: 'done', written: 5000, error: null });
    expect(sql('source', 'SELECT COUNT(*) AS n FROM copy')).toEqual([{ n: 5000 }]);
  });

  it('takes runs and mappings to another computer', async () => {
    const connections = { findOne: profile, findAll: () => ['source', 'target'].map(profile) } as unknown as ConnectionsService;
    const mappings = new MigrationMappingsService({ getDatabase: () => app } as unknown as StorageService, connections);
    const files = new MigrationFilesService(connections, mappings, runs);
    const definition = { ...(await define()), name: 'Customers' };
    const { id } = await ended((await runs.start(definition)).id);
    const exported = files.export([id], [mappings.save(definition).id]);
    expect(exported.connections).toEqual(['source', 'target'].map((name) => ({ id: name, name, type: 'sqlite' })));
    // On the other computer the connections have other ids, but the same names.
    const made = JSON.parse(JSON.stringify(exported).replace(/"(connectionId|id)":"(source|target)"/g, (_, key: string, name: string) => `"${key}":"0b1d7a52-8c1e-4b0e-9a53-3f0f6f1f7a1${name === 'source' ? 1 : 2}"`)) as Record<string, unknown> & { runs: object[]; mappings: object[] };
    runs.delete(id);
    expect(files.import(made)).toEqual({ mappings: 1, runs: 1, skipped: 0, unsupported: 0, missing: [] });
    expect(runs.get(id)).toMatchObject({ imported: true, status: 'done', rows: 120000, definition, progress: [{ written: 120000 }] });
    await expect(runs.resume(id)).rejects.toThrow('came from a file');
    expect(mappings.list().map(({ name }) => name)).toEqual(['Customers', 'Customers (2)']);
    expect(files.import({ ...made, connections: [], mappings: [] })).toMatchObject({ runs: 0, skipped: 1, missing: ['a connection without a name'] });
    expect(() => files.import({ ...made, mappings: [{ name: 'x', definition: { source: 1 } }] })).toThrow('damaged');
    expect(() => files.import({ format: 'other' })).toThrow('not a file');
    // An update migration of an earlier version is not read as a copy.
    const update = { ...made.mappings[0], definition: { ...definition, update: { keepOld: true } } };
    expect(files.import({ ...made, runs: [{ ...made.runs[0], kind: 'update' }], mappings: [update] })).toMatchObject({ mappings: 0, runs: 0, unsupported: 2 });
  });

  it('neither shows nor goes on with update migrations of earlier versions', async () => {
    const { id } = await ended((await runs.start(await define())).id);
    app.prepare("UPDATE migration_runs SET kind = 'update', status = 'stopped'").run();
    expect(runs.list()).toEqual([]);
    await expect(runs.resume(id)).rejects.toThrow('not found');
    // The record itself stays.
    expect(app.prepare('SELECT COUNT(*) AS n FROM migration_runs').get()).toEqual({ n: 1 });
  });

  it('refuses a condition that ends the query', async () => {
    const definition = await define();
    definition.tables[0].where = '1 = 1); DELETE FROM cust; --';
    await expect(runs.start(definition)).rejects.toThrow('more than one statement');
    expect(sql('source', 'SELECT COUNT(*) AS n FROM cust')).toEqual([{ n: 120000 }]);
  });

  it('goes on where it was stopped, also after the app was closed', async () => {
    const definition = await define({ rowsPerSecond: 200_000 });
    const { id } = await runs.start(definition);
    await until(id, (run) => run.progress[0].written > 5000);
    runs.stop(id);
    const stopped = await ended(id);
    expect(stopped).toMatchObject({ status: 'stopped', progress: [{ status: 'stopped', resumable: true }] });
    const [{ n }] = sql<{ n: number }>('target', 'SELECT COUNT(*) AS n FROM cust');
    expect(n).toBe(stopped.progress[0].written);
    expect(n).toBeLessThan(120000);

    // As if the app had been closed while it ran, a batch after the last saved state.
    app.prepare("UPDATE migration_runs SET status = 'running'").run();
    exec('source', `ATTACH '${file('target')}' AS t; INSERT INTO t.cust SELECT id, name, code, amount, photo, city FROM cust WHERE id = (SELECT MAX(id) + 1 FROM t.cust WHERE id < 15000)`);
    runs = newRuns();
    runs.onModuleInit();
    expect(runs.get(id).status).toBe('stopped');

    definition.options.rowsPerSecond = 0;
    const run = await ended((await runs.resume(id)).id);
    expect(run).toMatchObject({ status: 'done', progress: [{ status: 'done', skipped: 1, targetCount: 120000, warnings: [] }] });
  });

  it('leaves or overwrites the rows that are there', async () => {
    exec('target', "CREATE TABLE cust (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO cust VALUES (1, 'old'), (2, 'old')");
    const definition = await define({ writeMode: 'skip' });
    definition.tables[0].where = 'id <= 10';
    let run = await ended((await runs.start(definition)).id);
    expect(run.progress[0]).toMatchObject({ status: 'done', created: false, written: 8, skipped: 2 });
    expect(sql('target', 'SELECT name FROM cust WHERE id = 1')).toEqual([{ name: 'old' }]);
    run = await ended((await runs.start({ ...definition, options: { ...definition.options, writeMode: 'update' } })).id);
    expect(run.progress[0]).toMatchObject({ status: 'done', written: 10 });
    expect(sql('target', 'SELECT name FROM cust WHERE id = 1')).toEqual([{ name: 'Müşteri 1' }]);
  });

  it('finds the rows the target refuses', async () => {
    exec('target', "CREATE TABLE cust (id INTEGER PRIMARY KEY, name TEXT CHECK (name NOT LIKE '%77'))");
    const definition = await define({ maxErrors: 20 });
    definition.tables[0].where = 'id <= 1000';
    const run = await ended((await runs.start(definition)).id);
    expect(run.progress[0]).toMatchObject({ status: 'done', written: 990, rejected: 10 });
    expect(run.progress[0].errors[0].row).toBe('id = 77');

    const strict = await ended((await runs.start({ ...definition, tables: [{ ...definition.tables[0], action: 'empty' }], options: { ...definition.options, maxErrors: 0 } })).id);
    expect(strict.progress[0]).toMatchObject({ status: 'failed', written: 76, error: expect.stringContaining('id = 77') });
  });

  it('copies the result of a query in one go', async () => {
    const definition = await define({}, { query: 'SELECT city, COUNT(*) AS total FROM cust GROUP BY city;', target: 'cities' });
    const run = await ended((await runs.start(definition)).id);
    expect(run.progress[0]).toMatchObject({ status: 'done', method: 'stream', written: 2 });
    expect(sql('target', 'SELECT total FROM cities')).toEqual([{ total: 60000 }, { total: 60000 }]);
  });

  it('does not write to a read-only connection, or to the source table itself', async () => {
    const definition = await define();
    await expect(runs.start({ ...definition, target: source })).rejects.toThrow('same table');
    readOnly = true;
    await expect(runs.start(definition)).rejects.toThrow('read-only');
  });
});

describe('Run monitor', () => {
  it('counts connections and tells the slower side', () => {
    let now = 0;
    const stats = newStats();
    const monitor = new RunMonitor(stats, 2, () => now);
    const reader = monitor.open('source', 'A');
    const writers = [monitor.open('target', 'B'), monitor.open('target', 'B')];
    reader.is('reading');
    for (const writer of writers) writer.is('waiting');
    for (let second = 0; second < 10; second++) {
      now += 800;
      reader.is('waiting');
      writers[0].is('writing');
      now += 200;
      writers[0].is('waiting');
      reader.is('reading');
      monitor.tick();
    }
    const { source, target, slower, connections } = monitor.activity(null);
    expect([source.open, target.open, slower]).toEqual([1, 2, 'source']);
    expect(source.busy).toBeCloseTo(0.8);
    expect(target.busy).toBeCloseTo(0.1);
    expect(connections[0]).toMatchObject({ side: 'source', state: 'reading', sinceMs: 0 });
    expect(stats).toMatchObject({ peakSource: 1, peakTarget: 2, readMs: 8000, writeMs: 2000 });

    for (let second = 0; second < 20; second++) {
      reader.is('waiting');
      for (const writer of writers) writer.is('pausing');
      now += 1000;
      monitor.tick();
    }
    expect(monitor.activity(null).slower).toBe('limit');
    for (let second = 0; second < 30; second++) {
      monitor.batch(Array.from({ length: 500 }, () => ['x']));
      monitor.wrote(400);
      now += 1000;
      monitor.tick();
    }
    const speeds = monitor.activity(null);
    expect(Math.abs(speeds.source.rowsPerSecond! - 500)).toBeLessThan(40);
    expect(Math.abs(speeds.target.rowsPerSecond! - 400)).toBeLessThan(40);
    expect(stats).toMatchObject({ rowsRead: 15_000, rowsWritten: 12_000 });
    writers[1].closed();
    expect(monitor.activity(null).target.open).toBe(1);
    expect(stats.peakTarget).toBe(2);
  });

  it('estimates the size of a batch from some of its rows', () => {
    const stats = newStats();
    new RunMonitor(stats, 1).batch(Array.from({ length: 1000 }, () => ['x'.repeat(100), null]));
    expect(stats).toMatchObject({ batches: 1, bytes: 108_000 });
  });
});

describe('Rules', () => {
  const side = (type: DatabaseType) => ({ connection: { type }, driver: { dialect: { quoteIdentifier: (name: string) => name } } }) as unknown as Endpoint;
  const when = (type: DatabaseType, condition: Partial<MigrationCondition>) => {
    const text = caseSql(side(type), { cases: [{ match: 'all', conditions: [{ column: 'A', columnType: 'VARCHAR(20)', operator: 'eq', value: '', to: '', ...condition }], value: { kind: 'null', value: '', columnType: '' } }], otherwise: { kind: 'null', value: '', columnType: '' } });
    return /^CASE WHEN (.*) THEN 0 ELSE 1 END$/.exec(text)![1];
  };

  it('writes values as the source database reads them', () => {
    expect(when('db2i', { value: "O'Neil\\" })).toBe("T.A = 'O''Neil\\'");
    expect(when('mysql', { value: "O'Neil\\" })).toBe("T.A = 'O''Neil\\\\'");
    expect(when('mssql', { value: 'Şube' })).toBe("T.A = N'Şube'");
    expect(when('oracle', { columnType: 'DATE', operator: 'gte', value: '2024-01-31' })).toBe("T.A >= TIMESTAMP '2024-01-31 00:00:00'");
    expect(when('db2i', { columnType: 'DATE', operator: 'lt', value: '2024-01-31' })).toBe("T.A < DATE('2024-01-31')");
    expect(when('db2i', { columnType: 'TIMESTAMP', value: '2024-01-31 10:20' })).toBe("T.A = TIMESTAMP('2024-01-31-10.20.00')");
    expect(when('db2i', { columnType: 'DECIMAL(8,0)', operator: 'notIn', value: '1, 2' })).toBe('(T.A NOT IN (1, 2) OR T.A IS NULL)');
    expect(when('oracle', { columnType: 'NUMBER(1,0)', value: 'true' })).toBe('T.A = 1');
    expect(when('postgresql', { columnType: 'boolean', value: 'true' })).toBe('T.A = TRUE');
  });

  it('compares texts and empty values', () => {
    expect(when('oracle', { operator: 'contains', value: '50%_[' })).toBe("T.A LIKE '%50!%!_[%' ESCAPE '!'");
    expect(when('mssql', { operator: 'startsWith', value: '[' })).toBe("T.A LIKE '![%' ESCAPE '!'");
    expect(when('db2i', { columnType: 'CHAR(5)', operator: 'endsWith', value: 'X' })).toBe("RTRIM(T.A) LIKE '%X' ESCAPE '!'");
    expect(when('db2i', { operator: 'empty' })).toBe("(T.A IS NULL OR TRIM(T.A) = '')");
    expect(when('oracle', { operator: 'notEmpty' })).toBe('NOT (TRIM(T.A) IS NULL)');
    expect(when('db2i', { columnType: 'INTEGER', operator: 'empty' })).toBe('T.A IS NULL');
    expect(when('db2i', { operator: 'ne', value: 'A' })).toBe("(T.A <> 'A' OR T.A IS NULL)");
    expect(() => when('db2i', { columnType: 'INTEGER', operator: 'contains', value: '1' })).toThrow('only texts');
  });

  it('fits a typed value to its column', () => {
    const fit = (text: string, type: Parameters<typeof fixedValue>[1], nullable = true) => fixedValue(text, type, { trimChar: true, target: 'oracle', nullable });
    expect(fit('true', { kind: 'decimal', size: 1, scale: 0 })).toBe('1');
    expect(fit('false', { kind: 'char', size: 1 })).toBe('N');
    expect(fit('true', { kind: 'boolean' })).toBe(true);
    expect(fit('2024-05-01', { kind: 'timestamp' })).toBe('2024-05-01 00:00:00');
    expect(fit('', { kind: 'varchar', size: 5 }, false)).toBe(' ');
    expect(() => fit('ABCDEF', { kind: 'varchar', size: 5 })).toThrow('longer than 5');
    expect(() => fit('31.12.2024', { kind: 'date' })).toThrow('a date like');
  });
});

describe('Bulk statements', () => {
  const column = (name: string, dataType: string, kind: 'integer' | 'text' | 'timestamp' | 'binary', key = false) => ({ name, dataType, type: { kind }, key });
  const target = (mode: BulkTarget['mode']): BulkTarget => ({ schema: 'S', table: 'T', mode, columns: [column('ID', 'INTEGER', 'integer', true), column('NAME', 'VARCHAR(5)', 'text')] });

  it('splits a key without gaps', () => {
    expect(splitRange('-5', '4', 3)).toEqual([{ from: '-6', to: '-3' }, { from: '-3', to: '1' }, { from: '1', to: '5' }]);
    expect(splitRange('7', '7', 100)).toEqual([{ from: '7', to: '8' }]);
    expect(splitRange('1.5', '12345678901234567890', 1)).toEqual([{ from: '1', to: '12345678901234567891' }]);
  });

  it('writes the text of COPY', () => {
    expect(copyText([[1, null, 'a\tb\\c\n'], [true, Buffer.from([0, 255]), '']])).toBe('1\t\\N\ta\\tb\\\\c\\n\ntrue\t\\\\x00ff\t\n');
  });

  it('merges by the key', () => {
    expect(insertSql('oracle', oracleDialect, target('update'), [':1', ':2'])).toBe(
      'MERGE INTO "S"."T" t USING (SELECT :1 AS "ID", :2 AS "NAME" FROM DUAL) s ON (t."ID" = s."ID") WHEN MATCHED THEN UPDATE SET t."NAME" = s."NAME" WHEN NOT MATCHED THEN INSERT ("ID", "NAME") VALUES (s."ID", s."NAME")',
    );
    const numbered = target('insert');
    numbered.columns[0].value = '"S"."Q".NEXTVAL';
    expect(oracleInsert(numbered)).toEqual({ sql: 'INSERT INTO "S"."T" ("ID", "NAME") VALUES ("S"."Q".NEXTVAL, :1)', sent: [1] });
    expect(oracleInsert(target('insert'))).toEqual({ sql: 'INSERT INTO "S"."T" ("ID", "NAME") VALUES (:1, :2)', sent: [0, 1] });
    expect(insertSql('db2i', db2iDialect, target('skip'), ['?', '?'])).toBe(
      'MERGE INTO "S"."T" t USING (VALUES (CAST(? AS INTEGER), CAST(? AS VARCHAR(5)))) AS s ("ID", "NAME") ON (t."ID" = s."ID") WHEN NOT MATCHED THEN INSERT ("ID", "NAME") VALUES (s."ID", s."NAME")',
    );
  });

  it('sends dates to Oracle as text with a mask', () => {
    expect(oraclePlaceholder({ kind: 'timestamp', scale: 0 }, 1)).toBe("TO_DATE(:1, 'YYYY-MM-DD HH24:MI:SS')");
    expect(oracleValue({ kind: 'timestamp', scale: 6 }, '2024-05-01 10:00:00')).toBe('2024-05-01 10:00:00.0');
    expect(oracleValue({ kind: 'timestamptz' }, '2024-05-01 10:00:00.25+03:00')).toBe('2024-05-01 10:00:00.25+03:00');
  });

  it('sends rows to SQL Server as JSON', () => {
    const text = mssqlInsert({ ...target('insert'), columns: [column('Id', 'int', 'integer', true), column('At', 'datetime2(3)', 'timestamp'), column('Raw', 'varbinary(8)', 'binary')] }, true);
    expect(text).toContain("SELECT CONVERT(int, j.c0) AS [Id], CONVERT(datetime2(3), j.c1, 121) AS [At], CONVERT(varbinary(8), j.c2, 2) AS [Raw] FROM OPENJSON(@rows) WITH (c0 nvarchar(max) '$[0]'");
    expect(text).toContain('SET IDENTITY_INSERT [S].[T] ON;');
  });
});
