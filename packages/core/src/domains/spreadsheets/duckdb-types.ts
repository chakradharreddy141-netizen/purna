export type CellPrimitive = string | number | boolean | null;
export type TabularRow = Record<string, CellPrimitive>;

export interface DuckDbQueryResult {
  columns: string[];
  rows: TabularRow[];
  totalRowCount: number;
  exportBytes?: Uint8Array;
}

export interface DuckDbInputFile {
  filename: string;
  mime: string;
  bytes: Uint8Array;
}

const ARROW_BIGNUM_SYM = Symbol.for('isArrowBigNum');

export function normalizeCellValue(value: unknown): CellPrimitive {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) ? asNum : value.toString();
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === 'object' && (value as Record<symbol, unknown>)[ARROW_BIGNUM_SYM] === true) {
    const rawStr = value.toString();
    if (/^-?\d+$/.test(rawStr)) {
      const asNum = Number(rawStr);
      if (Number.isSafeInteger(asNum)) return asNum;
    }
    return rawStr;
  }
  return JSON.stringify(value);
}

export function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;+\s*$/, '');
}

export function buildSourceRelationSql(file: DuckDbInputFile): string {
  const safeName = file.filename.replace(/'/g, "''");
  const lower = file.filename.toLowerCase();
  if (file.mime === 'application/vnd.apache.parquet' || lower.endsWith('.parquet')) {
    return `read_parquet('${safeName}')`;
  }
  if (file.mime === 'application/json' || lower.endsWith('.json')) {
    return `read_json_auto('${safeName}')`;
  }
  if (file.mime === 'text/tab-separated-values' || lower.endsWith('.tsv')) {
    return `read_csv_auto('${safeName}', delim='\t')`;
  }
  return `read_csv_auto('${safeName}')`;
}
