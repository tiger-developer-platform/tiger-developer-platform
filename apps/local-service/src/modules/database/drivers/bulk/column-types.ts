import type { DatabaseType, MigrationNaming } from '@tiger-developer-platform/contracts';

/*
 * Column types of every database go through one neutral description: each
 * database's type names are read into it (`parseType`) and written from it
 * (`renderType`), so any pair of databases works without a table per pair.
 */

export type ColumnKind =
  | 'integer'
  | 'decimal'
  | 'float'
  | 'boolean'
  | 'char'
  | 'varchar'
  | 'text'
  | 'binary'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'timestamptz'
  | 'uuid'
  | 'json'
  | 'xml';

export interface ColumnType {
  kind: ColumnKind;
  /** integer, float: bits. char, varchar, binary: length (absent: no limit). decimal: precision (absent: any). */
  size?: number;
  /** decimal: digits after the point. time, timestamp: digits of a second. */
  scale?: number;
  /** The type is not known; its values are copied as text. */
  unknown?: true;
}

const integer = (size: number): ColumnType => ({ kind: 'integer', size });
const decimal = (size?: number, scale?: number): ColumnType => ({ kind: 'decimal', ...(size !== undefined && { size, scale: scale ?? 0 }) });

const DEFAULT_DECIMAL: Partial<Record<DatabaseType, [number, number]>> = {
  mysql: [10, 0],
  mariadb: [10, 0],
  mssql: [18, 0],
  db2: [5, 0],
  db2i: [5, 0],
};

/** Reads a type name such as `NUMBER(10,2)`, `character varying(50)` or `Nullable(DateTime64(3))`. */
export function parseType(database: DatabaseType, name: string): ColumnType {
  let text = name.trim();
  if (database === 'clickhouse') {
    for (let inner = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(text); inner; inner = /^(?:Nullable|LowCardinality)\((.*)\)$/s.exec(text)) text = inner[1];
  }
  // IBM i's catalog shortens some names.
  const upper = text.toUpperCase().replace(/\s+/g, ' ').replace(/^TIMESTMP\b/, 'TIMESTAMP').replace(/^VARG\b/, 'VARGRAPHIC').replace(/^VARBIN\b/, 'VARBINARY');
  // An array is copied as the text the database writes for it.
  if (upper.endsWith('[]') || /^(ARRAY|MAP|TUPLE|NESTED)\b/.test(upper)) return { kind: 'text', unknown: true };
  const args = (/\(([^)]*)\)/.exec(upper)?.[1] ?? '').split(',').map((part) => part.trim());
  const first = /^-?\d+$/.test(args[0]) ? Number(args[0]) : undefined;
  const second = /^-?\d+$/.test(args[1] ?? '') ? Number(args[1]) : undefined;
  const base = upper.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const unsigned = /\bUNSIGNED\b/.test(base);
  const word = base.replace(/\b(UNSIGNED|SIGNED|ZEROFILL|IDENTITY)\b.*$/, '').trim();
  const sized = (kind: 'char' | 'varchar' | 'binary', fallback?: number): ColumnType => {
    const size = first && first > 0 ? first : fallback;
    return size === undefined ? { kind: kind === 'binary' ? 'binary' : 'text' } : { kind, size };
  };

  if (/FOR BIT DATA/.test(base)) return sized('binary');
  if (/^(TIMESTAMP|TIME)(TZ)?\b/.test(word) && !(database === 'mssql' && word === 'TIMESTAMP')) {
    const zoned = /WITH (LOCAL )?TIME ZONE|TZ$/.test(word);
    if (word.startsWith('TIMESTAMP')) {
      return { kind: zoned ? 'timestamptz' : 'timestamp', scale: first ?? (database === 'mysql' || database === 'mariadb' ? 0 : 6) };
    }
    return { kind: 'time', scale: first ?? (database === 'mssql' ? 7 : database === 'postgresql' ? 6 : 0) };
  }

  switch (word) {
    case 'TINYINT':
      return integer(database === 'mssql' || unsigned ? 16 : 8);
    case 'SMALLINT':
    case 'INT2':
    case 'SMALLSERIAL':
    case 'YEAR':
      return integer(unsigned ? 32 : 16);
    case 'MEDIUMINT':
      return integer(32);
    case 'INT':
    case 'INTEGER':
    case 'INT4':
    case 'SERIAL':
      return integer(unsigned || database === 'sqlite' ? 64 : 32);
    case 'BIGINT':
    case 'INT8':
    case 'BIGSERIAL':
      if (database === 'clickhouse') return integer(8);
      return unsigned ? decimal(20, 0) : integer(64);
    case 'UINT8':
    case 'INT16':
      return integer(16);
    case 'UINT16':
    case 'INT32':
      return integer(32);
    case 'UINT32':
    case 'INT64':
      return integer(64);
    case 'UINT64':
      return decimal(20, 0);
    case 'INT128':
    case 'INT256':
    case 'UINT128':
    case 'UINT256':
      return decimal();
    case 'DECIMAL':
    case 'NUMERIC':
    case 'DEC':
    case 'NUMBER': {
      if (first === undefined) {
        const fallback = DEFAULT_DECIMAL[database];
        return fallback ? decimal(...fallback) : decimal();
      }
      const scale = second ?? 0;
      // Oracle: NUMBER(5,-2) holds up to seven digits; NUMBER(2,5) is 0.000xx.
      return scale < 0 ? decimal(first - scale, 0) : decimal(Math.max(first, scale), scale);
    }
    case 'DECFLOAT':
      return decimal();
    case 'MONEY':
      return decimal(19, database === 'postgresql' ? 2 : 4);
    case 'SMALLMONEY':
      return decimal(10, 4);
    case 'REAL':
    case 'FLOAT4':
    case 'FLOAT32':
    case 'BINARY_FLOAT':
      return { kind: 'float', size: database === 'sqlite' ? 64 : 32 };
    case 'FLOAT':
      return { kind: 'float', size: (database === 'mysql' || database === 'mariadb') && (first ?? 0) <= 24 ? 32 : 64 };
    case 'DOUBLE':
    case 'DOUBLE PRECISION':
    case 'FLOAT8':
    case 'FLOAT64':
    case 'BINARY_DOUBLE':
      return { kind: 'float', size: 64 };
    case 'BOOLEAN':
    case 'BOOL':
      return { kind: 'boolean' };
    case 'BIT':
      if (database === 'mssql') return { kind: 'boolean' };
      return database === 'postgresql' ? { kind: 'varchar', size: first ?? 1 } : (first ?? 1) === 1 ? { kind: 'boolean' } : decimal(20, 0);
    case 'VARBIT':
    case 'BIT VARYING':
      return sized('varchar');
    case 'CHAR':
    case 'CHARACTER':
    case 'NCHAR':
    case 'BPCHAR':
    case 'GRAPHIC':
    case 'FIXEDSTRING':
      return sized('char', 1);
    case 'VARCHAR':
    case 'CHARACTER VARYING':
    case 'CHAR VARYING':
    case 'NVARCHAR':
    case 'VARCHAR2':
    case 'NVARCHAR2':
    case 'VARGRAPHIC':
      return sized('varchar');
    case 'NAME':
      return { kind: 'varchar', size: 63 };
    case 'TINYTEXT':
    case 'ENUM':
    case 'ENUM8':
    case 'ENUM16':
    case 'SYSNAME':
      return { kind: 'varchar', size: 255 };
    case 'SET':
      return { kind: 'varchar', size: 1000 };
    case 'ROWID':
    case 'UROWID':
      return database === 'db2i' ? { kind: 'binary', size: 40 } : { kind: 'varchar', size: 4000 };
    case 'TEXT':
    case 'MEDIUMTEXT':
    case 'LONGTEXT':
    case 'NTEXT':
    case 'CITEXT':
    case 'CLOB':
    case 'NCLOB':
    case 'DBCLOB':
    case 'LONG':
    case 'LONG VARCHAR':
    case 'LONG VARGRAPHIC':
    case 'STRING':
      return { kind: 'text' };
    case 'BINARY':
      return sized('binary', 1);
    case 'VARBINARY':
    case 'RAW':
      return sized('binary');
    case 'TIMESTAMP':
    case 'ROWVERSION':
      return { kind: 'binary', size: 8 };
    case 'BYTEA':
    case 'BLOB':
    case 'TINYBLOB':
    case 'MEDIUMBLOB':
    case 'LONGBLOB':
    case 'IMAGE':
    case 'LONG RAW':
    case 'LONG VARBINARY':
      return { kind: 'binary' };
    case 'DATE':
      // Oracle's DATE has a time of day.
      return database === 'oracle' ? { kind: 'timestamp', scale: 0 } : { kind: 'date' };
    case 'DATE32':
      return { kind: 'date' };
    case 'DATETIME':
      return { kind: 'timestamp', scale: database === 'mssql' ? 3 : (first ?? 0) };
    case 'SMALLDATETIME':
      return { kind: 'timestamp', scale: 0 };
    case 'DATETIME2':
      return { kind: 'timestamp', scale: first ?? 7 };
    case 'DATETIME64':
      return { kind: 'timestamp', scale: first ?? 3 };
    case 'DATETIMEOFFSET':
      return { kind: 'timestamptz', scale: first ?? 7 };
    case 'UUID':
    case 'UNIQUEIDENTIFIER':
      return { kind: 'uuid' };
    case 'JSON':
    case 'JSONB':
      return { kind: 'json' };
    case 'XML':
    case 'XMLTYPE':
      return { kind: 'xml' };
    default:
      return { kind: 'text', unknown: true };
  }
}

/** Precision and scale within what the database allows; the digits before the point are kept first. */
function fitDecimal(type: ColumnType, max: number): string {
  const size = Math.min(type.size!, max);
  const before = type.size! - (type.scale ?? 0);
  return `${size},${Math.max(0, Math.min(type.scale ?? 0, size - Math.min(before, size)))}`;
}

const digits = (type: ColumnType, max: number, fallback: number) => Math.min(type.scale ?? fallback, max);

/** The database's type for a column; `key`: it is part of the primary key, where long text is not allowed. */
export function renderType(database: DatabaseType, type: ColumnType, key = false): string {
  const { kind, size } = type;
  const bits = size ?? 64;
  switch (database) {
    case 'oracle':
      switch (kind) {
        case 'integer':
          return `NUMBER(${bits <= 8 ? 3 : bits <= 16 ? 5 : bits <= 32 ? 10 : 19})`;
        case 'decimal':
          return size === undefined ? 'NUMBER' : `NUMBER(${fitDecimal(type, 38)})`;
        case 'float':
          return bits <= 32 ? 'BINARY_FLOAT' : 'BINARY_DOUBLE';
        case 'boolean':
          return 'NUMBER(1)';
        case 'char':
          return size! <= 2000 ? `CHAR(${size} CHAR)` : renderType(database, { kind: 'varchar', size }, key);
        case 'varchar':
          return size! <= 4000 ? `VARCHAR2(${size} CHAR)` : 'CLOB';
        case 'uuid':
          return 'VARCHAR2(36 CHAR)';
        case 'binary':
          return size !== undefined && size <= 2000 ? `RAW(${size})` : 'BLOB';
        case 'date':
          return 'DATE';
        case 'time':
          return 'VARCHAR2(18 CHAR)';
        case 'timestamp':
          return type.scale === 0 ? 'DATE' : `TIMESTAMP(${digits(type, 9, 6)})`;
        case 'timestamptz':
          return `TIMESTAMP(${digits(type, 9, 6)}) WITH TIME ZONE`;
        default:
          return key ? 'VARCHAR2(1000 CHAR)' : 'CLOB';
      }
    case 'postgresql':
      switch (kind) {
        case 'integer':
          return bits <= 16 ? 'smallint' : bits <= 32 ? 'integer' : 'bigint';
        case 'decimal':
          return size === undefined ? 'numeric' : `numeric(${fitDecimal(type, 1000)})`;
        case 'float':
          return bits <= 32 ? 'real' : 'double precision';
        case 'char':
        case 'varchar':
          return `${kind}(${size})`;
        case 'binary':
          return 'bytea';
        case 'time':
        case 'timestamp':
        case 'timestamptz':
          return `${kind}(${digits(type, 6, 6)})`;
        case 'json':
          return 'jsonb';
        default:
          return kind;
      }
    case 'mysql':
    case 'mariadb':
      switch (kind) {
        case 'integer':
          return bits <= 8 ? 'TINYINT' : bits <= 16 ? 'SMALLINT' : bits <= 32 ? 'INT' : 'BIGINT';
        case 'decimal':
          return size === undefined ? 'DECIMAL(65,20)' : `DECIMAL(${fitMySql(type)})`;
        case 'float':
          return bits <= 32 ? 'FLOAT' : 'DOUBLE';
        case 'boolean':
          return 'TINYINT(1)';
        case 'char':
          return size! <= 255 ? `CHAR(${size})` : renderType(database, { kind: 'varchar', size }, key);
        case 'varchar':
          return size! <= 4000 ? `VARCHAR(${size})` : 'LONGTEXT';
        case 'uuid':
          return 'CHAR(36)';
        case 'binary':
          return size !== undefined && size <= 4000 ? `VARBINARY(${size})` : 'LONGBLOB';
        case 'date':
          return 'DATE';
        case 'time':
          return `TIME(${digits(type, 6, 0)})`;
        case 'timestamp':
        case 'timestamptz':
          return `DATETIME(${digits(type, 6, 6)})`;
        case 'json':
          return 'JSON';
        default:
          return key ? 'VARCHAR(500)' : 'LONGTEXT';
      }
    case 'mssql':
      switch (kind) {
        case 'integer':
          return bits <= 16 ? 'smallint' : bits <= 32 ? 'int' : 'bigint';
        case 'decimal':
          return size === undefined ? 'decimal(38,10)' : `decimal(${fitDecimal(type, 38)})`;
        case 'float':
          return bits <= 32 ? 'real' : 'float';
        case 'boolean':
          return 'bit';
        case 'char':
        case 'varchar':
          return size! <= 4000 ? `n${kind}(${size})` : 'nvarchar(max)';
        case 'uuid':
          return 'uniqueidentifier';
        case 'binary':
          return size !== undefined && size <= 8000 ? `varbinary(${size})` : 'varbinary(max)';
        case 'date':
          return 'date';
        case 'time':
          return `time(${digits(type, 7, 7)})`;
        case 'timestamp':
          return `datetime2(${digits(type, 7, 7)})`;
        case 'timestamptz':
          return `datetimeoffset(${digits(type, 7, 7)})`;
        case 'xml':
          return 'xml';
        default:
          return key ? 'nvarchar(450)' : 'nvarchar(max)';
      }
    case 'db2':
    case 'db2i':
      switch (kind) {
        case 'integer':
          return bits <= 16 ? 'SMALLINT' : bits <= 32 ? 'INTEGER' : 'BIGINT';
        case 'decimal':
          return size === undefined ? 'DECFLOAT(34)' : `DECIMAL(${fitDecimal(type, database === 'db2i' ? 63 : 31)})`;
        case 'float':
          return bits <= 32 ? 'REAL' : 'DOUBLE';
        case 'boolean':
          return 'SMALLINT';
        case 'char':
          // Lengths are in bytes on Db2 for LUW, in characters of a Unicode CCSID on IBM i.
          return size! <= 255 ? `CHAR(${size}${unicode(database)}` : renderType(database, { kind: 'varchar', size }, key);
        case 'varchar':
          return size! <= 8000 ? `VARCHAR(${size}${unicode(database)}` : `CLOB(${Math.min(size! * 4, 2_147_483_647)}${unicode(database)}`;
        case 'uuid':
          return 'CHAR(36)';
        case 'binary':
          return size !== undefined && size <= 8000 ? `VARBINARY(${size})` : 'BLOB(2G)';
        case 'date':
          return 'DATE';
        case 'time':
          return 'TIME';
        case 'timestamp':
        case 'timestamptz':
          return type.scale === undefined || type.scale === 6 ? 'TIMESTAMP' : `TIMESTAMP(${digits(type, 12, 6)})`;
        default:
          return key ? `VARCHAR(500${unicode(database)}` : `CLOB(${database === 'db2i' ? '1G' : '2G'}${unicode(database)}`;
      }
    case 'clickhouse':
      switch (kind) {
        case 'integer':
          return `Int${bits}`;
        case 'decimal':
          return size === undefined ? 'Decimal(76, 20)' : `Decimal(${fitDecimal(type, 76).replace(',', ', ')})`;
        case 'float':
          return `Float${bits}`;
        case 'boolean':
          return 'Bool';
        case 'uuid':
          return 'UUID';
        case 'date':
          return 'Date32';
        case 'timestamp':
          return `DateTime64(${digits(type, 9, 6)})`;
        case 'timestamptz':
          return `DateTime64(${digits(type, 9, 6)}, 'UTC')`;
        default:
          return 'String';
      }
    default:
      // SQLite: the type names give the column its affinity.
      switch (kind) {
        case 'integer':
          return 'INTEGER';
        case 'boolean':
          return 'BOOLEAN';
        case 'decimal':
          return size === undefined ? 'NUMERIC' : `DECIMAL(${size},${type.scale ?? 0})`;
        case 'float':
          return 'REAL';
        case 'binary':
          return 'BLOB';
        case 'date':
          return 'DATE';
        case 'timestamp':
        case 'timestamptz':
          return 'DATETIME';
        case 'char':
        case 'varchar':
          return `VARCHAR(${size})`;
        default:
          return 'TEXT';
      }
  }
}

const unicode = (database: DatabaseType) => (database === 'db2i' ? ') CCSID 1208' : ')');

/** MySQL allows 65 digits, 30 of them after the point. */
function fitMySql(type: ColumnType): string {
  const [size, scale] = fitDecimal(type, 65).split(',').map(Number);
  return `${size - Math.max(0, scale - 30)},${Math.min(scale, 30)}`;
}

/** What is lost when a value of one type is kept in another; null when nothing is. */
export function lossOf(from: ColumnType, to: ColumnType): string | null {
  const numbers = ['integer', 'decimal', 'float'];
  if (from.unknown) return 'the type is not known, its values are copied as text';
  if (from.kind === 'timestamptz' && to.kind === 'timestamp') return 'times are stored in UTC, without a time zone';
  if (from.kind === 'timestamp' && to.kind === 'date') return 'the time of day is lost';
  if (from.kind === 'float' && to.kind === 'float' && (from.size ?? 64) > (to.size ?? 64)) return 'digits are lost';
  if (from.kind === 'decimal' && to.kind === 'float') return 'numbers with more than 15 digits are rounded';
  if (from.kind === 'decimal' && to.kind === 'decimal' && to.size !== undefined) {
    if (from.size === undefined) return `numbers that do not fit ${to.size} digits, ${to.scale ?? 0} after the point, are rounded or rejected`;
    if ((from.scale ?? 0) > (to.scale ?? 0)) return 'digits after the point are rounded';
    if (from.size - (from.scale ?? 0) > to.size - (to.scale ?? 0)) return 'large numbers are rejected';
  }
  if (from.kind === 'integer' && to.kind === 'integer' && (from.size ?? 64) > (to.size ?? 64)) return 'large numbers are rejected';
  if (from.kind === 'decimal' && to.kind === 'integer' && (from.scale ?? 0) > 0) return 'digits after the point are rounded or rejected';
  if (['char', 'varchar', 'binary'].includes(to.kind) && to.size !== undefined) {
    if (['char', 'varchar', 'binary'].includes(from.kind) && (from.size ?? Infinity) > to.size) return `values longer than ${to.size} are rejected`;
    if (from.kind === 'text') return `values longer than ${to.size} are rejected`;
  }
  if (numbers.includes(to.kind) && ['char', 'varchar', 'text'].includes(from.kind)) return 'text that is not a number is rejected';
  if (['date', 'timestamp', 'timestamptz', 'time'].includes(to.kind) && !['date', 'timestamp', 'timestamptz', 'time'].includes(from.kind)) {
    return numbers.includes(from.kind) ? 'numbers are not dates: give a source expression that makes one' : 'text that is not a date is rejected';
  }
  if (to.kind === 'boolean' && from.kind !== 'boolean') return 'only 0 and 1, true and false, Y and N are accepted';
  return null;
}

/** Name of a created table or column, as is usual in the target database. */
export function targetName(name: string, database: DatabaseType, naming: MigrationNaming): string {
  const style = naming !== 'target' ? naming : ['oracle', 'db2', 'db2i'].includes(database) ? 'upper' : ['postgresql', 'mysql', 'mariadb', 'clickhouse'].includes(database) ? 'lower' : 'keep';
  // Not by the computer's language: "i" would become "İ" in Turkish.
  const text = style === 'upper' ? name.toUpperCase() : style === 'lower' ? name.toLowerCase() : name;
  const longest = database === 'postgresql' ? 63 : ['mysql', 'mariadb'].includes(database) ? 64 : 128;
  return text.slice(0, longest);
}
