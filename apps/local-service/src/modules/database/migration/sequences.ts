import { BadRequestException } from '@nestjs/common';
import type { DatabaseType, MigrationTable } from '@tiger-developer-platform/contracts';

import { rowsOf, tableRef, type Endpoint } from './catalog';
import { included } from './selection';

/** Statement that takes the next `count` numbers of a sequence, one per row; null for databases without sequences. */
export function nextValuesSql(database: DatabaseType, sequence: string, count: number): string | null {
  switch (database) {
    case 'postgresql':
      return `SELECT CAST(nextval('${sequence.replace(/'/g, "''")}') AS text) AS "value" FROM generate_series(1, ${count})`;
    case 'oracle':
      return `SELECT TO_CHAR(${sequence}.NEXTVAL) AS "value" FROM DUAL CONNECT BY LEVEL <= ${count}`;
    case 'mssql':
      // NEXT VALUE FOR is refused in a query with TOP.
      return `SELECT CAST(NEXT VALUE FOR ${sequence} AS varchar(40)) AS value FROM (SELECT ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS n FROM sys.all_columns a CROSS JOIN sys.all_columns b) r WHERE r.n <= ${count}`;
    case 'db2':
    case 'db2i':
      return `WITH R (N) AS (SELECT 1 FROM SYSIBM.SYSDUMMY1 UNION ALL SELECT N + 1 FROM R WHERE N < ${count}) SELECT VARCHAR(NEXT VALUE FOR ${sequence}) AS "value" FROM R`;
    default:
      return null;
  }
}

/** Takes numbers from a sequence of the target. Numbers of rows that are refused later are not given back. */
export async function nextValues(target: Endpoint, sequence: string, count: number): Promise<string[]> {
  const sql = nextValuesSql(target.connection.type, tableRef(target, sequence), count);
  if (!sql) throw new BadRequestException('The target database has no sequences.');
  const values = (await rowsOf(target, sql, [], count + 1)).map((row) => String(row.value).trim());
  if (values.length !== count) throw new Error(`Sequence ${sequence} gave ${values.length} numbers instead of ${count}.`);
  return values;
}

/** Why a sequence of the mapping cannot be used; null when all are there. */
export async function sequenceProblem(target: Endpoint, table: MigrationTable): Promise<string | null> {
  const used = included(table).filter((column) => column.sequence);
  if (used.length === 0) return null;
  if (nextValuesSql(target.connection.type, '', 1) === null) return `${table.target}.${used[0].target}: the target database has no sequences.`;
  const objects = (await target.driver.getSchemaObjects?.(target.connection, target.password, target.schema)) ?? [];
  const names = new Set(objects.filter((object) => object.type === 'sequence').map((object) => object.name));
  const missing = used.find((column) => !names.has(column.sequence!));
  return missing ? `${table.target}.${missing.target}: sequence ${missing.sequence} was not found in ${target.schema}.` : null;
}
