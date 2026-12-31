import type { DatabaseType, MigrationColumn } from '@tiger-developer-platform/contracts';

import { mysqlDialect, oracleDialect } from '../database/drivers/sql-dialects';
import { lossOf, parseType, renderType, targetName } from '../database/drivers/bulk/column-types';
import { createIndexDdl, createTableDdl } from './target-ddl';
import { converter } from '../database/drivers/bulk/values';

const convert = (from: DatabaseType, type: string, to: DatabaseType) => renderType(to, parseType(from, type));

describe('Column types', () => {
  it.each<[DatabaseType, string, DatabaseType, string]>([
    ['db2i', 'CHAR(10)', 'oracle', 'CHAR(10 CHAR)'],
    ['db2i', 'DECIMAL(11,2)', 'oracle', 'NUMBER(11,2)'],
    ['db2i', 'NUMERIC(8,0)', 'oracle', 'NUMBER(8,0)'],
    ['db2i', 'TIMESTAMP', 'oracle', 'TIMESTAMP(6)'],
    ['db2i', 'TIMESTMP', 'oracle', 'TIMESTAMP(6)'],
    ['db2i', 'VARCHAR(5000)', 'oracle', 'CLOB'],
    ['db2', 'CHAR(16) FOR BIT DATA', 'oracle', 'RAW(16)'],
    ['oracle', 'NUMBER', 'postgresql', 'numeric'],
    ['oracle', 'NUMBER(5,-2)', 'postgresql', 'numeric(7,0)'],
    ['oracle', 'DATE', 'postgresql', 'timestamp(0)'],
    ['oracle', 'TIMESTAMP(3) WITH TIME ZONE', 'mssql', 'datetimeoffset(3)'],
    ['oracle', 'VARCHAR2(4000)', 'mysql', 'VARCHAR(4000)'],
    ['mysql', 'bigint(20) unsigned', 'postgresql', 'numeric(20,0)'],
    ['mysql', "enum('a','b')", 'postgresql', 'varchar(255)'],
    ['mysql', 'int unsigned', 'mssql', 'bigint'],
    ['mssql', 'nvarchar(max)', 'oracle', 'CLOB'],
    ['mssql', 'timestamp', 'postgresql', 'bytea'],
    ['mssql', 'bit', 'oracle', 'NUMBER(1)'],
    ['postgresql', 'character varying(50)', 'db2i', 'VARCHAR(50) CCSID 1208'],
    ['postgresql', 'timestamp(3) without time zone', 'mysql', 'DATETIME(3)'],
    ['postgresql', 'integer[]', 'mysql', 'LONGTEXT'],
    ['postgresql', 'uuid', 'mssql', 'uniqueidentifier'],
    ['clickhouse', "LowCardinality(Nullable(String))", 'postgresql', 'text'],
    ['clickhouse', "Nullable(DateTime64(3, 'UTC'))", 'oracle', 'TIMESTAMP(3)'],
    ['postgresql', 'numeric(50,30)', 'mssql', 'decimal(38,18)'],
  ])('%s %s → %s %s', (from, type, to, expected) => {
    expect(convert(from, type, to)).toBe(expected);
  });

  it('tells what a smaller type loses', () => {
    expect(lossOf({ kind: 'decimal', size: 11, scale: 2 }, { kind: 'decimal', size: 11, scale: 2 })).toBeNull();
    expect(lossOf({ kind: 'varchar', size: 50 }, { kind: 'varchar', size: 20 })).toMatch(/longer than 20/);
    expect(lossOf({ kind: 'decimal', size: 8, scale: 0 }, { kind: 'date' })).toMatch(/expression/);
  });

  it('names tables as the target database does, whatever the language of the computer', () => {
    expect(targetName('CUST_ID', 'postgresql', 'target')).toBe('cust_id');
    expect(targetName('siparis', 'oracle', 'target')).toBe('SIPARIS');
    expect(targetName('Siparis', 'mssql', 'target')).toBe('Siparis');
  });
});

describe('Target DDL', () => {
  const column = (source: string, targetType: string, more: Partial<MigrationColumn> = {}): MigrationColumn => ({
    source, expression: null, sourceType: '', target: source, targetType, nullable: true, key: false, include: true, ...more,
  });
  const columns = [column('ID', 'NUMBER(10)', { key: true }), column('NAME', 'VARCHAR2(50 CHAR)', { nullable: false }), column('X#', 'CLOB'), column('OLD', 'DATE', { include: false })];

  it('creates the table with its key', () => {
    expect(createTableDdl('oracle', oracleDialect, 'APP', 'CUST', columns)).toBe(
      'CREATE TABLE "APP"."CUST" (\n  "ID" NUMBER(10) NOT NULL,\n  "NAME" VARCHAR2(50 CHAR) NOT NULL,\n  "X#" CLOB,\n  PRIMARY KEY ("ID")\n)',
    );
  });

  it('creates the indexes that can be', () => {
    const index = (name: string, ...names: string[]) => ({ name, columns: names, unique: false, primary: false });
    const made = createIndexDdl('mysql', mysqlDialect, 'app', 'cust', columns, [index('a', 'NAME'), index('b', 'NAME'), index('c', 'OLD'), index('d', 'X#'), index('e', 'ID')]);
    expect(made).toEqual(['CREATE INDEX `cust_NAME_ix2` ON `app`.`cust` (`NAME`)']);
  });
});

describe('Values', () => {
  const run = (from: string, to: string, value: Parameters<ReturnType<typeof converter>>[0], target: DatabaseType = 'postgresql', nullable = true) =>
    converter(parseType('postgresql', from), parseType('postgresql', to), { trimChar: true, target, nullable })(value);

  it('keeps every digit and moves no date', () => {
    expect(run('numeric', 'numeric', '12345678901234567890.123')).toBe('12345678901234567890.123');
    expect(run('timestamp', 'timestamp(3)', '2016-03-27T03:30:00.123456')).toBe('2016-03-27 03:30:00.123');
    expect(run('date', 'timestamp', '0001-01-01')).toBe('0001-01-01 00:00:00');
    expect(run('timestamp', 'date', '2024-05-01 23:59:59')).toBe('2024-05-01');
    expect(run('timestamptz', 'timestamp', '2024-05-01 01:30:00.5+03')).toBe('2024-04-30 22:30:00.5');
    expect(run('timestamp', 'timestamptz', '2024-05-01 01:30:00')).toBe('2024-05-01 01:30:00+00:00');
  });

  it('handles the text of old databases', () => {
    expect(run('char(5)', 'varchar(5)', 'AB   ')).toBe('AB');
    expect(run('varchar(5)', 'varchar(5)', 'AB   ')).toBe('AB   ');
    expect(run('char(5)', 'text', 'A\0B')).toBe('AB');
    expect(run('char(5)', 'text', '     ', 'oracle', false)).toBe(' ');
    expect(run('char(1)', 'boolean', 'Y')).toBe(true);
    expect(() => run('char(1)', 'boolean', 'X')).toThrow(/not true or false/);
  });
});
