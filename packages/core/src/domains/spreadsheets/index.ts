import { executeDuckDbQuery } from '#duckdb-bridge';
import { zipSync } from 'fflate';
import * as XLSX from 'xlsx';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { WorkerInputPayload } from '../../worker/protocol';
import {
  normalizeCellValue,
  sanitizeFormulaCell,
  sanitizeRowsForSpreadsheetExport,
  type TabularRow,
} from './duckdb-types';

function sanitizeWorksheetCells(sheet: XLSX.WorkSheet): void {
  for (const addr of Object.keys(sheet)) {
    if (addr.startsWith('!')) continue;
    const cell = sheet[addr] as XLSX.CellObject | undefined;
    if (!cell || typeof cell.v !== 'string') continue;
    const safe = sanitizeFormulaCell(cell.v);
    if (safe !== cell.v) {
      cell.v = safe;
      delete cell.w;
    }
  }
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const PARQUET_MIME = 'application/vnd.apache.parquet';
const PREVIEW_ROW_LIMIT = 150;

interface ParsedDataset {
  columns: string[];
  rows: TabularRow[];
  sheetNames?: string[];
}

function rowsToNormalizedTable(rawRows: Array<Record<string, unknown>>): ParsedDataset {
  const colSet = new Set<string>();
  for (const row of rawRows) {
    for (const key of Object.keys(row)) {
      colSet.add(key);
    }
  }
  const columns = Array.from(colSet);
  const rows: TabularRow[] = rawRows.map((raw) => {
    const out: TabularRow = {};
    for (const col of columns) {
      out[col] = normalizeCellValue(raw[col]);
    }
    return out;
  });
  return { columns, rows };
}

function parseJsonRows(text: string): ParsedDataset {
  const parsed = JSON.parse(text);
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? [parsed]
      : [];
  const objRows = arr.map((item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? (item as Record<string, unknown>)
      : { value: item },
  );
  return rowsToNormalizedTable(objRows);
}

async function parseInputDataset(
  input: WorkerInputPayload,
  requestedSheet?: string,
): Promise<ParsedDataset> {
  const lower = input.name.toLowerCase();

  if (input.mime === PARQUET_MIME || lower.endsWith('.parquet')) {
    const bytes = getInputBytes(input);
    const res = await executeDuckDbQuery(
      { filename: input.name || 'data.parquet', mime: PARQUET_MIME, bytes },
      'SELECT * FROM input',
    );
    return { columns: res.columns, rows: res.rows };
  }

  if (input.mime === 'application/json' || lower.endsWith('.json')) {
    return parseJsonRows(getInputText(input));
  }

  const bytes = getInputBytes(input);
  const isTsv = input.mime === 'text/tab-separated-values' || lower.endsWith('.tsv');
  const workbook = isTsv
    ? XLSX.read(new TextDecoder().decode(bytes), { type: 'string', FS: '\t' })
    : XLSX.read(bytes, { type: 'array' });

  const sheetNames = workbook.SheetNames;
  const targetSheetName =
    requestedSheet && sheetNames.includes(requestedSheet) ? requestedSheet : sheetNames[0];
  if (!targetSheetName) {
    return { columns: [], rows: [], sheetNames };
  }
  const sheet = workbook.Sheets[targetSheetName]!;
  const raw = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
  return { ...rowsToNormalizedTable(raw), sheetNames };
}

async function serializeDataset(
  dataset: ParsedDataset,
  targetFormat: string,
  baseName: string,
): Promise<{ bytes: Uint8Array; mime: string; filename: string }> {
  if (targetFormat === 'json') {
    const json = `${JSON.stringify(dataset.rows, null, 2)}\n`;
    return {
      bytes: new TextEncoder().encode(json),
      mime: 'application/json',
      filename: replaceExtension(baseName, 'json'),
    };
  }

  if (targetFormat === 'parquet') {
    const csvText = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(dataset.rows));
    const csvBytes = new TextEncoder().encode(csvText);
    const res = await executeDuckDbQuery(
      { filename: 'temp.csv', mime: 'text/csv', bytes: csvBytes },
      'SELECT * FROM input',
      'parquet',
    );
    return {
      bytes: res.exportBytes ?? new Uint8Array(),
      mime: PARQUET_MIME,
      filename: replaceExtension(baseName, 'parquet'),
    };
  }

  const sheet = XLSX.utils.json_to_sheet(sanitizeRowsForSpreadsheetExport(dataset.rows));
  if (targetFormat === 'tsv') {
    const tsv = XLSX.utils.sheet_to_csv(sheet, { FS: '\t' });
    return {
      bytes: new TextEncoder().encode(tsv),
      mime: 'text/tab-separated-values',
      filename: replaceExtension(baseName, 'tsv'),
    };
  }

  if (targetFormat === 'xlsx') {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, sheet, 'Data');
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    return {
      bytes: new Uint8Array(out),
      mime: XLSX_MIME,
      filename: replaceExtension(baseName, 'xlsx'),
    };
  }

  const csv = XLSX.utils.sheet_to_csv(sheet);
  return {
    bytes: new TextEncoder().encode(csv),
    mime: 'text/csv',
    filename: replaceExtension(baseName, 'csv'),
  };
}

export const runSpreadsheetConvert: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Spreadsheet Converter requires one input file or text dataset.');

  const targetFormat =
    typeof rawParams.targetFormat === 'string' ? rawParams.targetFormat : 'csv';
  const sheetName = typeof rawParams.sheetName === 'string' ? rawParams.sheetName.trim() : '';

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: `Parsing ${input.name}` });
  const dataset = await parseInputDataset(input, sheetName);

  onProgress?.({
    jobId,
    stage: 'processing',
    percent: 65,
    message: `Encoding as ${targetFormat.toUpperCase()}`,
  });
  const serialized = await serializeDataset(dataset, targetFormat, input.name);

  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Preparing table preview' });
  return [
    {
      id: `${jobId}-sheet`,
      filename: serialized.filename,
      mime: serialized.mime,
      bytes: toArrayBuffer(serialized.bytes),
      previewKind: 'table',
      previewData: {
        columns: dataset.columns,
        rows: dataset.rows.slice(0, PREVIEW_ROW_LIMIT),
        totalRowCount: dataset.rows.length,
        truncated: dataset.rows.length > PREVIEW_ROW_LIMIT,
        sheetNames: dataset.sheetNames,
        summaryText: `Converted ${dataset.rows.length} row(s) x ${dataset.columns.length} column(s) to ${targetFormat.toUpperCase()}.`,
      },
    },
  ];
};

function uniqueSheetName(raw: string, used: Set<string>): string {
  const sanitized = (raw.replace(/[\\/?*[\]:]/g, '_').trim() || 'Sheet').slice(0, 28);
  if (!used.has(sanitized)) {
    used.add(sanitized);
    return sanitized;
  }
  let idx = 2;
  while (used.has(`${sanitized.slice(0, 24)}_${idx}`)) idx += 1;
  const candidate = `${sanitized.slice(0, 24)}_${idx}`;
  used.add(candidate);
  return candidate;
}

export const runSpreadsheetMergeSplit: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  if (inputs.length === 0) throw new Error('Workbook tool requires at least one CSV or XLSX file.');

  const operation =
    typeof rawParams.operation === 'string' ? rawParams.operation : 'merge-sheets';

  if (operation === 'split-sheets-zip') {
    const first = inputs[0]!;
    onProgress?.({ jobId, stage: 'reading', percent: 30, message: `Reading sheets from ${first.name}` });
    const bytes = getInputBytes(first);
    const wb = XLSX.read(bytes, { type: 'array' });
    if (wb.SheetNames.length === 0) throw new Error('Workbook has no sheets to split.');

    const zipMap: Record<string, Uint8Array> = {};
    const summaryRows: TabularRow[] = [];

    for (const name of wb.SheetNames) {
      const sheet = wb.Sheets[name]!;
      sanitizeWorksheetCells(sheet);
      const csv = XLSX.utils.sheet_to_csv(sheet);
      const safeFile = `${name.replace(/[^a-zA-Z0-9._-]/g, '_')}.csv`;
      const encoded = new TextEncoder().encode(csv);
      zipMap[safeFile] = encoded;
      const rows = XLSX.utils.sheet_to_json(sheet);
      summaryRows.push({ sheet: name, outputFile: safeFile, rowCount: rows.length });
    }

    const zipped = zipSync(zipMap);
    return [
      {
        id: `${jobId}-split-sheets`,
        filename: `${first.name.replace(/\.[^.]+$/, '')}-sheets.zip`,
        mime: 'application/zip',
        bytes: toArrayBuffer(zipped),
        previewKind: 'table',
        previewData: {
          columns: ['sheet', 'outputFile', 'rowCount'],
          rows: summaryRows,
          totalRowCount: summaryRows.length,
          truncated: false,
          sheetNames: wb.SheetNames,
          summaryText: `Split ${wb.SheetNames.length} sheet(s) into CSV files inside ZIP.`,
        },
      },
    ];
  }

  if (operation === 'merge-rows') {
    const combined: TabularRow[] = [];
    const colSet = new Set<string>();
    for (let i = 0; i < inputs.length; i += 1) {
      const input = inputs[i]!;
      onProgress?.({
        jobId,
        stage: 'processing',
        percent: Math.round(((i + 0.5) / inputs.length) * 70) + 15,
        message: `Merging rows from ${input.name}`,
      });
      const parsed = await parseInputDataset(input);
      for (const col of parsed.columns) colSet.add(col);
      combined.push(...parsed.rows);
    }

    const columns = Array.from(colSet);
    const serialized = await serializeDataset({ columns, rows: combined }, 'xlsx', 'merged-rows');
    return [
      {
        id: `${jobId}-merged-rows`,
        filename: serialized.filename,
        mime: serialized.mime,
        bytes: toArrayBuffer(serialized.bytes),
        previewKind: 'table',
        previewData: {
          columns,
          rows: combined.slice(0, PREVIEW_ROW_LIMIT),
          totalRowCount: combined.length,
          truncated: combined.length > PREVIEW_ROW_LIMIT,
          summaryText: `Concatenated ${combined.length} total row(s) from ${inputs.length} file(s).`,
        },
      },
    ];
  }

  // merge-sheets
  const outWb = XLSX.utils.book_new();
  const usedNames = new Set<string>();
  const summaryRows: TabularRow[] = [];

  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.round(((i + 0.5) / inputs.length) * 70) + 15,
      message: `Packing ${input.name}`,
    });
    const bytes = getInputBytes(input);
    const inWb = input.name.toLowerCase().endsWith('.tsv')
      ? XLSX.read(new TextDecoder().decode(bytes), { type: 'string', FS: '\t' })
      : XLSX.read(bytes, { type: 'array' });

    const stem = input.name.replace(/\.[^.]+$/, '');
    for (const origSheet of inWb.SheetNames) {
      const sheet = inWb.Sheets[origSheet]!;
      sanitizeWorksheetCells(sheet);
      const label = inWb.SheetNames.length > 1 ? `${stem}_${origSheet}` : stem;
      const finalName = uniqueSheetName(label, usedNames);
      XLSX.utils.book_append_sheet(outWb, sheet, finalName);
      summaryRows.push({
        sourceFile: input.name,
        sheetName: finalName,
        rowCount: XLSX.utils.sheet_to_json(sheet).length,
      });
    }
  }

  const outArr = XLSX.write(outWb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return [
    {
      id: `${jobId}-merged-sheets`,
      filename: 'merged-workbook.xlsx',
      mime: XLSX_MIME,
      bytes: outArr,
      previewKind: 'table',
      previewData: {
        columns: ['sourceFile', 'sheetName', 'rowCount'],
        rows: summaryRows,
        totalRowCount: summaryRows.length,
        truncated: false,
        sheetNames: outWb.SheetNames,
        summaryText: `Combined ${outWb.SheetNames.length} sheet(s) into merged-workbook.xlsx.`,
      },
    },
  ];
};

export const runDataCleanDedupe: LocalToolHandler = async (
  jobId,
  inputs,
  rawParams,
  onProgress,
) => {
  const input = inputs[0];
  if (!input) throw new Error('Clean & Deduplicate requires one dataset.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: `Loading ${input.name}` });
  const dataset = await parseInputDataset(input);

  const trimWhitespace = rawParams.trimWhitespace !== false;
  const dropEmptyRows =
    typeof rawParams.dropEmptyRows === 'boolean'
      ? rawParams.dropEmptyRows
      : typeof rawParams.removeEmptyRows === 'boolean'
        ? rawParams.removeEmptyRows
        : true;
  const deduplicate = rawParams.deduplicate !== false;
  const keyColumnsRaw = typeof rawParams.keyColumns === 'string' ? rawParams.keyColumns.trim() : '';
  const outputFormat =
    typeof rawParams.outputFormat === 'string' && rawParams.outputFormat.trim()
      ? rawParams.outputFormat.trim()
      : typeof rawParams.targetFormat === 'string' && rawParams.targetFormat.trim()
        ? rawParams.targetFormat.trim()
        : 'csv';

  const keyCols = keyColumnsRaw
    ? keyColumnsRaw
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean)
    : dataset.columns;

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Cleaning and deduplicating rows' });
  const seen = new Set<string>();
  const cleanedRows: TabularRow[] = [];

  for (const row of dataset.rows) {
    const normalizedRow: TabularRow = {};
    let hasValue = false;

    for (const col of dataset.columns) {
      let val = row[col] ?? null;
      if (trimWhitespace && typeof val === 'string') {
        val = val.trim();
      }
      if (val !== null && val !== '') hasValue = true;
      normalizedRow[col] = val;
    }

    if (dropEmptyRows && !hasValue) continue;

    if (deduplicate) {
      const dedupeKey = JSON.stringify(keyCols.map((k) => normalizedRow[k] ?? null));
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
    }
    cleanedRows.push(normalizedRow);
  }

  const removedCount = dataset.rows.length - cleanedRows.length;
  const serialized = await serializeDataset(
    { columns: dataset.columns, rows: cleanedRows },
    outputFormat,
    `${input.name.replace(/\.[^.]+$/, '')}-cleaned`,
  );

  return [
    {
      id: `${jobId}-cleaned`,
      filename: serialized.filename,
      mime: serialized.mime,
      bytes: toArrayBuffer(serialized.bytes),
      previewKind: 'table',
      previewData: {
        columns: dataset.columns,
        rows: cleanedRows.slice(0, PREVIEW_ROW_LIMIT),
        totalRowCount: cleanedRows.length,
        truncated: cleanedRows.length > PREVIEW_ROW_LIMIT,
        summaryText: `Kept ${cleanedRows.length} unique row(s); removed ${removedCount} duplicate or empty row(s).`,
      },
    },
  ];
};

export const runDuckDbSql: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('DuckDB SQL Query requires one CSV, JSON, or Parquet input.');

  const sql =
    typeof rawParams.sql === 'string' && rawParams.sql.trim()
      ? rawParams.sql.trim()
      : 'SELECT * FROM input LIMIT 100;';
  const outputFormat = typeof rawParams.outputFormat === 'string' ? rawParams.outputFormat : 'json';

  onProgress?.({ jobId, stage: 'initializing', percent: 20, message: 'Initializing DuckDB-Wasm' });
  const bytes = getInputBytes(input);
  const safeInputName = input.name || (input.mime === 'application/json' ? 'data.json' : 'data.csv');

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Executing SQL query' });
  const result = await executeDuckDbQuery(
    { filename: safeInputName, mime: input.mime, bytes },
    sql,
    outputFormat === 'parquet' || outputFormat === 'csv' ? outputFormat : undefined,
  );

  let outBytes: Uint8Array;
  let outMime: string;
  let outExt: string;

  if (outputFormat === 'parquet') {
    outBytes = result.exportBytes ?? new Uint8Array();
    outMime = PARQUET_MIME;
    outExt = 'parquet';
  } else if (outputFormat === 'csv') {
    outBytes = result.exportBytes ?? new Uint8Array();
    outMime = 'text/csv';
    outExt = 'csv';
  } else {
    outBytes = new TextEncoder().encode(`${JSON.stringify(result.rows, null, 2)}\n`);
    outMime = 'application/json';
    outExt = 'json';
  }

  return [
    {
      id: `${jobId}-sql`,
      filename: replaceExtension(safeInputName, outExt),
      mime: outMime,
      bytes: toArrayBuffer(outBytes),
      previewKind: 'table',
      previewData: {
        columns: result.columns,
        rows: result.rows.slice(0, PREVIEW_ROW_LIMIT),
        totalRowCount: result.totalRowCount,
        truncated: result.totalRowCount > PREVIEW_ROW_LIMIT,
        executedSql: sql,
        summaryText: `Query returned ${result.totalRowCount} row(s) x ${result.columns.length} column(s).`,
      },
    },
  ];
};

import {
  runDataProfilerStats,
  runSpreadsheetJoinDiff,
  runSpreadsheetPiiMask,
  runSpreadsheetSplitPartition,
} from './analytics-ops';

export const SPREADSHEETS_HANDLERS: Record<string, LocalToolHandler> = {
  'spreadsheet-convert': runSpreadsheetConvert,
  'spreadsheet-merge-split': runSpreadsheetMergeSplit,
  'data-clean-dedupe': runDataCleanDedupe,
  'duckdb-sql': runDuckDbSql,
  'data-profiler-stats': runDataProfilerStats,
  'spreadsheet-join-diff': runSpreadsheetJoinDiff,
  'spreadsheet-split-partition': runSpreadsheetSplitPartition,
  'spreadsheet-pii-mask': runSpreadsheetPiiMask,
};

export function createSpreadsheetsEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(SPREADSHEETS_HANDLERS, scratch);
}
