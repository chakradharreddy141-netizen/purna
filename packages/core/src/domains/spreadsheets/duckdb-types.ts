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

export interface DuckDbQueryOptions {
  allowSummarize?: boolean;
}

export const DUCKDB_PREVIEW_ROW_LIMIT = 150;

const ARROW_BIGNUM_SYM = Symbol.for('isArrowBigNum');
const FORMULA_TRIGGER_RE = /^[=+\-@\t\r]/;
const FORBIDDEN_SQL_KEYWORD_RE =
  /\b(ATTACH|DETACH|COPY|CREATE|DROP|INSERT|UPDATE|DELETE|MERGE|UPSERT|ALTER|PRAGMA|EXPORT|IMPORT|CALL|LOAD|INSTALL|FORCE|SET|RESET|USE|BEGIN|COMMIT|ROLLBACK|TRANSACTION|VACUUM|CHECKPOINT)\b/i;
const FORBIDDEN_SQL_FUNCTION_RE =
  /\b(?:read_csv|read_csv_auto|read_parquet|read_json|read_json_auto|read_ndjson|read_ndjson_auto|read_text|read_blob|parquet_scan|parquet_metadata|parquet_schema|iceberg_scan|delta_scan|sqlite_scan|postgres_scan|mysql_scan|glob|http_get|getenv)\s*\(/i;

export function sanitizeFormulaCell(val: string): string;
export function sanitizeFormulaCell(val: CellPrimitive): CellPrimitive;
export function sanitizeFormulaCell(val: CellPrimitive): CellPrimitive {
  if (typeof val === 'string' && FORMULA_TRIGGER_RE.test(val)) {
    return `'${val}`;
  }
  return val;
}

export function sanitizeRowsForSpreadsheetExport(rows: TabularRow[]): TabularRow[] {
  return rows.map((row) => {
    const out: TabularRow = {};
    for (const [key, val] of Object.entries(row)) {
      const safeKey = FORMULA_TRIGGER_RE.test(key) ? `'${key}` : key;
      out[safeKey] = sanitizeFormulaCell(val);
    }
    return out;
  });
}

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

/**
 * Strip SQL comments/strings to validate that a user query is a single
 * read-only SELECT or WITH CTE statement without DDL/DML/side-effect commands.
 */
export function validateReadOnlySql(rawSql: string, options?: DuckDbQueryOptions): string {
  const cleanedParts: string[] = [];
  const scanParts: string[] = [];
  let i = 0;

  while (i < rawSql.length) {
    const ch = rawSql[i]!;
    const next = rawSql[i + 1];

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < rawSql.length && rawSql[i] !== '\n') i += 1;
      cleanedParts.push(' ');
      scanParts.push(' ');
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      let closed = false;
      while (i < rawSql.length) {
        if (rawSql[i] === '*' && rawSql[i + 1] === '/') {
          i += 2;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error('Unterminated block comment in SQL query.');
      }
      cleanedParts.push(' ');
      scanParts.push(' ');
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      i += 1;
      let closed = false;
      while (i < rawSql.length) {
        if (rawSql[i] === quote) {
          if (rawSql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          closed = true;
          break;
        }
        i += 1;
      }
      if (!closed) {
        throw new Error(`Unterminated ${quote === "'" ? 'string literal' : 'quoted identifier'} in SQL query.`);
      }
      cleanedParts.push(rawSql.slice(start, i));
      scanParts.push(`${quote} ${quote}`);
      continue;
    }

    cleanedParts.push(ch);
    scanParts.push(ch);
    i += 1;
  }

  const cleaned = cleanedParts.join('').trim().replace(/;\s*$/, '').trim();
  const scanStripped = scanParts.join('').trim().replace(/;\s*$/, '').trim();

  if (!cleaned || !scanStripped) {
    throw new Error('SQL query cannot be empty.');
  }
  if (scanStripped.includes(';')) {
    throw new Error('Multiple SQL statements are not allowed.');
  }

  const forbidden = FORBIDDEN_SQL_KEYWORD_RE.exec(scanStripped);
  if (forbidden) {
    throw new Error(
      `Disallowed SQL keyword "${forbidden[1]!.toUpperCase()}": only read-only SELECT or WITH queries are permitted.`,
    );
  }
  const forbiddenFn = FORBIDDEN_SQL_FUNCTION_RE.exec(scanStripped);
  if (forbiddenFn) {
    throw new Error(
      `Disallowed external/filesystem table function "${forbiddenFn[0].replace(/\($/, '')}": query only the loaded "input" view.`,
    );
  }

  const allowedLead = options?.allowSummarize ? /^(?:SELECT|WITH|SUMMARIZE)\b/i : /^(?:SELECT|WITH)\b/i;
  if (!allowedLead.test(scanStripped)) {
    throw new Error('Only read-only SELECT or WITH CTE queries are permitted.');
  }

  return cleaned;
}

export function mapArrowTableRows(table: {
  schema: { fields: Array<{ name: string }> };
  toArray(): Array<{ toJSON(): Record<string, unknown> }>;
}): { columns: string[]; rows: TabularRow[] } {
  const columns = table.schema.fields.map((f) => f.name);
  const rows: TabularRow[] = table.toArray().map((rowObj) => {
    const json = rowObj.toJSON();
    const out: TabularRow = {};
    for (const col of columns) {
      out[col] = normalizeCellValue(json[col]);
    }
    return out;
  });
  return { columns, rows };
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
