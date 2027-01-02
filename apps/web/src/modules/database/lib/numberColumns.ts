import type { ColumnInfo } from './columnInfo.ts';
import { declaredSortKind } from './resultSort.ts';

/** How the numbers of a result column are shown. */
export interface NumberColumn {
  /** `declared`: also numbers that came as text, as exact ones do. `byValue`: the type is not known. */
  numbers: 'declared' | 'byValue' | 'none';
  /** With thousands separators. Keys and years are names more than amounts. */
  grouped: boolean;
}

const KEY_NAME = /(^|_)(id|ID|Id)$|[a-z]I[dD]$/;
const YEAR_NAME = /(^|_)(year|yil|yıl)$|[a-z]Year$/;

export function numberColumn(name: string, info: ColumnInfo | undefined, isKey = false): NumberColumn {
  const type = info?.type?.toLowerCase() ?? '';
  const kind = /^(packed|zoned)/.test(type) ? 'number' : declaredSortKind(type);
  return {
    numbers: kind === 'number' ? 'declared' : kind === null ? 'byValue' : 'none',
    grouped: !isKey && !info?.primaryKey && !info?.foreignKey && !KEY_NAME.test(name) && !YEAR_NAME.test(/[a-z]/.test(name) ? name : name.toLowerCase()) && !/^(year|oid|xid)/.test(type),
  };
}

/** The text of a number, as the database gave it; null when the value is not one in this column. */
export function numberText(value: unknown, { numbers }: NumberColumn): string | null {
  if (numbers === 'none') return null;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  return numbers === 'declared' && typeof value === 'string' && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value) ? value : null;
}
