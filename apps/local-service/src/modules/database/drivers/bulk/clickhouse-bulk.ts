import type { ClickHouseClient } from '@clickhouse/client';
import { randomUUID } from 'node:crypto';

import type { CellValue } from '../../migration/values';
import { clickhouseDialect } from '../sql-dialects';
import { inBatches, type BulkReader, type BulkTarget, type BulkWriter } from './bulk';

export function openClickHouseReader(client: ClickHouseClient): BulkReader {
  let queryId: string | null = null;
  return {
    async *read(sql, limits) {
      queryId = randomUUID();
      const result = await client.query({
        query: sql,
        format: 'JSONCompactEachRow',
        query_id: queryId,
        clickhouse_settings: { output_format_json_quote_64bit_integers: 1, output_format_json_quote_decimals: 1, max_execution_time: 0 },
      });
      const rows = (async function* () {
        for await (const chunk of result.stream()) {
          for (const row of chunk as Array<{ json(): unknown[] }>) {
            yield row.json().map((value) => (typeof value === 'object' && value !== null ? JSON.stringify(value) : (value as CellValue)));
          }
        }
      })();
      try {
        yield* inBatches(rows, limits);
      } finally {
        queryId = null;
        result.close();
      }
    },
    cancel: async () => {
      if (queryId) await client.command({ query: 'KILL QUERY WHERE query_id = {id:String} ASYNC', query_params: { id: queryId } });
    },
    close: () => client.close(),
  };
}

export function openClickHouseWriter(client: ClickHouseClient, target: BulkTarget): BulkWriter {
  if (target.mode !== 'insert') throw new Error('ClickHouse tables have no unique keys: rows can only be added.');
  const quote = clickhouseDialect.quoteIdentifier;
  return {
    async write(rows) {
      await client.insert({
        table: `${quote(target.schema)}.${quote(target.table)}`,
        // The library writes the names as they are.
        columns: target.columns.map((column) => quote(column.name)) as [string, ...string[]],
        values: rows.map((row) => row.map((value) => (Buffer.isBuffer(value) ? value.toString('hex') : typeof value === 'bigint' ? value.toString() : value))),
        format: 'JSONCompactEachRow',
        clickhouse_settings: { date_time_input_format: 'best_effort' },
      });
      return rows.length;
    },
    close: () => client.close(),
  };
}
