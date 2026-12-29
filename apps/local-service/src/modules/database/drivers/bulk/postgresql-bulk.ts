import { Client, types as pgTypes, type PoolConfig, type Submittable } from 'pg';

import type { CellValue } from '../../migration/values';
import { postgresDialect } from '../sql-dialects';
import { FIRST_FETCH, nextFetch, type BulkReader, type BulkTarget, type BulkWriter } from './bulk';

const BOOL_OID = 16;
const BYTEA_OID = 17;

/** Everything as the server writes it; only booleans and bytes are converted. */
const TEXT_TYPES = {
  getTypeParser: ((oid: number, format?: 'text' | 'binary') =>
    oid === BOOL_OID ? (value: string) => value === 't' : oid === BYTEA_OID ? pgTypes.getTypeParser(oid, format) : (value: string) => value) as typeof pgTypes.getTypeParser,
};

async function connect(config: PoolConfig, settings: string[]): Promise<Client> {
  const client = new Client({ ...config, types: TEXT_TYPES, statement_timeout: 0, application_name: 'Tiger Developer Platform (migration)' });
  // The failed query reports a lost connection.
  client.on('error', () => undefined);
  await client.connect();
  try {
    await client.query(settings.map((setting) => `SET ${setting}`).join('; '));
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
  return client;
}

/** The server process, as pg_stat_activity shows it. */
const sessionOf = (client: Client) => String((client as unknown as { processID: number | null }).processID ?? '') || null;

const COMMON = ["TIME ZONE 'UTC'", "DateStyle = 'ISO, YMD'", 'idle_in_transaction_session_timeout = 0'];

export async function openPostgresReader(config: PoolConfig): Promise<BulkReader> {
  // All rows will be read: the plan must not be chosen for the first ones.
  const client = await connect(config, [...COMMON, 'cursor_tuple_fraction = 1', "bytea_output = 'hex'"]);
  return {
    session: sessionOf(client),
    async *read(sql, limits) {
      await client.query('BEGIN READ ONLY');
      try {
        await client.query(`DECLARE tiger_migration NO SCROLL CURSOR FOR ${sql}`);
        for (let size = Math.min(limits.rows, FIRST_FETCH); ; ) {
          const { rows } = await client.query<CellValue[]>({ text: `FETCH ${size} FROM tiger_migration`, rowMode: 'array' });
          if (rows.length) yield rows;
          if (rows.length < size) break;
          size = nextFetch(rows, limits);
        }
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
      }
    },
    cancel: async () => {
      const { processID } = client as unknown as { processID: number };
      const other = new Client({ ...config, connectionTimeoutMillis: 5_000 });
      other.on('error', () => undefined);
      try {
        await other.connect();
        await other.query('SELECT pg_cancel_backend($1)', [processID]);
      } finally {
        await other.end().catch(() => undefined);
      }
    },
    close: () => client.end().catch(() => undefined),
  };
}

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

/** Rows in the text format of COPY. */
export function copyText(rows: CellValue[][]): string {
  let text = '';
  for (const row of rows) {
    for (let index = 0; index < row.length; index++) {
      const value = row[index];
      if (index) text += '\t';
      if (value === null) text += '\\N';
      else if (typeof value === 'string') text += /[\\\n\r\t]/.test(value) ? value.replace(/[\\\n\r\t]/g, (char) => ESCAPES[char]) : value;
      else if (Buffer.isBuffer(value)) text += `\\\\x${value.toString('hex')}`;
      else text += String(value);
    }
    text += '\n';
  }
  return text;
}

interface CopyConnection {
  query(text: string): void;
  sendCopyFromChunk(chunk: Buffer): void;
  endCopyFrom(): void;
}

/** COPY … FROM STDIN with the data at hand: the fastest way to load rows, in one statement. */
function copyIn(client: Client, sql: string, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    client.query({
      submit: (connection: CopyConnection) => connection.query(sql),
      handleCopyInResponse: (connection: CopyConnection) => {
        connection.sendCopyFromChunk(data);
        connection.endCopyFrom();
      },
      handleCommandComplete: () => undefined,
      handleReadyForQuery: () => resolve(),
      handleError: (error: Error) => reject(error),
    } as unknown as Submittable);
  });
}

export async function openPostgresWriter(config: PoolConfig, target: BulkTarget): Promise<BulkWriter> {
  const client = await connect(config, [...COMMON, "lock_timeout = '60s'"]);
  const quote = postgresDialect.quoteIdentifier;
  const table = `${quote(target.schema)}.${quote(target.table)}`;
  const names = target.columns.map((column) => quote(column.name)).join(', ');
  const keys = target.columns.filter((column) => column.key).map((column) => quote(column.name));
  const others = target.columns.filter((column) => !column.key).map((column) => quote(column.name));

  try {
    if (target.mode !== 'insert') {
      if (keys.length === 0) throw new Error(`${target.table} has no key to find existing rows with.`);
      await client.query(`CREATE TEMP TABLE tiger_stage AS SELECT ${names} FROM ${table} WITH NO DATA`);
    }
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }

  return {
    session: sessionOf(client),
    async write(rows) {
      const data = Buffer.from(copyText(rows), 'utf8');
      if (target.mode === 'insert') {
        await copyIn(client, `COPY ${table} (${names}) FROM STDIN`, data);
        return rows.length;
      }
      try {
        await client.query('BEGIN');
        await copyIn(client, `COPY tiger_stage (${names}) FROM STDIN`, data);
        const action = target.mode === 'update' && others.length ? `UPDATE SET ${others.map((name) => `${name} = excluded.${name}`).join(', ')}` : 'NOTHING';
        const result = await client.query(`INSERT INTO ${table} (${names}) OVERRIDING SYSTEM VALUE SELECT ${names} FROM tiger_stage ON CONFLICT (${keys.join(', ')}) DO ${action}`);
        await client.query('TRUNCATE tiger_stage; COMMIT');
        return result.rowCount ?? rows.length;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    },
    close: () => client.end().catch(() => undefined),
  };
}
