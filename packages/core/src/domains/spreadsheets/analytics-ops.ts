import { executeDuckDbQuery } from '#duckdb-bridge';
import * as XLSX from 'xlsx';
import { buildZipOutputArtifact } from '../../tools/binary-helpers';
import {
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { WorkerInputPayload } from '../../worker/protocol';
import { normalizeCellValue, sanitizeRowsForSpreadsheetExport, type TabularRow } from './duckdb-types';

const PREVIEW_ROW_LIMIT = 150;
const UTF8_ENCODER = new TextEncoder();

async function loadTableFromInput(input: WorkerInputPayload): Promise<{ columns: string[]; rows: TabularRow[] }> {
  const lower = input.name.toLowerCase();
  if (input.mime === 'application/vnd.apache.parquet' || lower.endsWith('.parquet')) {
    const res = await executeDuckDbQuery(
      { filename: input.name || 'data.parquet', mime: input.mime, bytes: getInputBytes(input) },
      'SELECT * FROM input',
    );
    return { columns: res.columns, rows: res.rows };
  }
  if (input.mime === 'application/json' || lower.endsWith('.json')) {
    const parsed = JSON.parse(getInputText(input));
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const colSet = new Set<string>();
    arr.forEach((r) => {
      if (r && typeof r === 'object') Object.keys(r as Record<string, unknown>).forEach((k) => colSet.add(k));
    });
    const columns = Array.from(colSet);
    const rows = arr.map((r) => {
      const out: TabularRow = {};
      columns.forEach((c) => {
        out[c] = normalizeCellValue((r as Record<string, unknown>)?.[c]);
      });
      return out;
    });
    return { columns, rows };
  }
  const bytes = getInputBytes(input);
  const isTsv = input.mime === 'text/tab-separated-values' || lower.endsWith('.tsv');
  const wb = isTsv
    ? XLSX.read(new TextDecoder().decode(bytes), { type: 'string', FS: '\t' })
    : XLSX.read(bytes, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]!];
  const raw = sheet ? XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null }) : [];
  const colSet = new Set<string>();
  raw.forEach((r) => Object.keys(r).forEach((k) => colSet.add(k)));
  const columns = Array.from(colSet);
  const rows = raw.map((r) => {
    const out: TabularRow = {};
    columns.forEach((c) => {
      out[c] = normalizeCellValue(r[c]);
    });
    return out;
  });
  return { columns, rows };
}

export const runDataProfilerStats: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Data Profiler requires one CSV, XLSX, JSON, or Parquet file.');

  onProgress?.({ jobId, stage: 'initializing', percent: 25, message: 'Profiling dataset via DuckDB SUMMARIZE' });
  const bytes =
    input.mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    input.name.toLowerCase().endsWith('.xlsx')
      ? UTF8_ENCODER.encode(XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet((await loadTableFromInput(input)).rows)))
      : getInputBytes(input);
  const filename = bytes !== getInputBytes(input) ? `${input.name}.csv` : input.name || 'data.csv';

  const summary = await executeDuckDbQuery(
    { filename, mime: input.mime, bytes },
    'SUMMARIZE SELECT * FROM input',
    undefined,
    { allowSummarize: true },
  );
  const json = UTF8_ENCODER.encode(`${JSON.stringify(summary.rows, null, 2)}\n`);

  return [
    {
      id: `${jobId}-profile`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-profile.json`,
      mime: 'application/json',
      bytes: toArrayBuffer(json),
      previewKind: 'table',
      previewData: {
        columns: summary.columns,
        rows: summary.rows.slice(0, PREVIEW_ROW_LIMIT),
        totalRowCount: summary.totalRowCount,
        truncated: summary.totalRowCount > PREVIEW_ROW_LIMIT,
        executedSql: 'SUMMARIZE SELECT * FROM input',
        summaryText: `Profiled ${summary.totalRowCount} column(s) with distribution statistics.`,
      },
    },
  ];
};

export const runSpreadsheetJoinDiff: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) throw new Error('Dataset Join & Diff requires 2 tables (Slot A and Slot B).');
  const [leftTable, rightTable] = await Promise.all([loadTableFromInput(inputs[0]!), loadTableFromInput(inputs[1]!)]);

  const keyCol =
    (typeof rawParams.keyColumn === 'string' && rawParams.keyColumn.trim()) ||
    leftTable.columns.find((c) => rightTable.columns.includes(c)) ||
    leftTable.columns[0];
  if (!keyCol) throw new Error('Could not find a join/diff key column across datasets.');

  const mode = rawParams.mode === 'diff' || rawParams.mode === 'left-join' ? rawParams.mode : 'inner-join';
  onProgress?.({ jobId, stage: 'processing', percent: 55, message: `Running ${mode} on column "${keyCol}"` });

  const rightIndex = new Map<string, TabularRow[]>();
  for (const r of rightTable.rows) {
    const k = String(r[keyCol] ?? '');
    const list = rightIndex.get(k);
    if (list) list.push(r);
    else rightIndex.set(k, [r]);
  }

  let outColumns: string[];
  const outRows: TabularRow[] = [];

  if (mode === 'diff') {
    outColumns = ['_diffStatus', keyCol, ...leftTable.columns.filter((c) => c !== keyCol)];
    const leftIndex = new Map<string, TabularRow[]>();
    for (const lr of leftTable.rows) {
      const k = String(lr[keyCol] ?? '');
      const list = leftIndex.get(k);
      if (list) list.push(lr);
      else leftIndex.set(k, [lr]);
    }

    for (const [k, lRows] of leftIndex.entries()) {
      const rRows = rightIndex.get(k) ?? [];
      const maxLen = Math.max(lRows.length, rRows.length);
      for (let i = 0; i < maxLen; i += 1) {
        const lr = lRows[i];
        const rr = rRows[i];
        if (lr && !rr) {
          outRows.push({ _diffStatus: 'REMOVED', ...lr });
        } else if (!lr && rr) {
          outRows.push({ _diffStatus: 'ADDED', ...rr });
        } else if (lr && rr) {
          const changed = leftTable.columns.some((c) => String(lr[c] ?? '') !== String(rr[c] ?? ''));
          if (changed) outRows.push({ _diffStatus: 'MODIFIED', ...rr });
        }
      }
    }
    for (const [k, rRows] of rightIndex.entries()) {
      if (!leftIndex.has(k)) {
        for (const rr of rRows) outRows.push({ _diffStatus: 'ADDED', ...rr });
      }
    }
  } else {
    const rightCols = rightTable.columns.filter((c) => c !== keyCol);
    const extraRightCols = rightCols.map((c) => (leftTable.columns.includes(c) ? `right_${c}` : c));
    outColumns = [...leftTable.columns, ...extraRightCols];
    for (const lr of leftTable.rows) {
      const matches = rightIndex.get(String(lr[keyCol] ?? ''));
      if (!matches || matches.length === 0) {
        if (mode === 'inner-join') continue;
        const merged: TabularRow = { ...lr };
        for (const c of rightCols) {
          const destKey = leftTable.columns.includes(c) ? `right_${c}` : c;
          merged[destKey] = null;
        }
        outRows.push(merged);
        continue;
      }
      for (const rr of matches) {
        const merged: TabularRow = { ...lr };
        for (const c of rightCols) {
          const destKey = leftTable.columns.includes(c) ? `right_${c}` : c;
          merged[destKey] = rr[c] ?? null;
        }
        outRows.push(merged);
      }
    }
  }

  const csv = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(sanitizeRowsForSpreadsheetExport(outRows)));
  const encoded = UTF8_ENCODER.encode(csv);
  const safeKeyCol = keyCol.replace(/[^a-zA-Z0-9._-]+/g, '_') || 'key';
  return [
    {
      id: `${jobId}-join-diff`,
      filename: `${mode}-${safeKeyCol}.csv`,
      mime: 'text/csv',
      bytes: toArrayBuffer(encoded),
      previewKind: 'table',
      previewData: {
        columns: outColumns,
        rows: outRows.slice(0, PREVIEW_ROW_LIMIT),
        totalRowCount: outRows.length,
        truncated: outRows.length > PREVIEW_ROW_LIMIT,
        summaryText: `${mode === 'diff' ? 'Detected' : 'Joined'} ${outRows.length} row(s) keyed by "${keyCol}".`,
      },
    },
  ];
};

export const runSpreadsheetSplitPartition: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Split & Partition Dataset requires one spreadsheet/CSV/JSON input.');

  const table = await loadTableFromInput(input);
  const mode = rawParams.mode === 'partition-column' ? 'partition-column' : 'chunk-rows';
  const zipMap: Record<string, Uint8Array> = {};

  onProgress?.({ jobId, stage: 'processing', percent: 55, message: 'Splitting rows into output files' });

  if (mode === 'partition-column') {
    const col = (typeof rawParams.partitionColumn === 'string' && rawParams.partitionColumn.trim()) || table.columns[0];
    if (!col) throw new Error('Dataset has no columns to partition.');
    const safeCol = col.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '') || 'col';
    const groups = new Map<string, { label: string; rows: TabularRow[] }>();
    for (const row of table.rows) {
      const rawVal = row[col] ?? null;
      const mapKey = rawVal === null ? 'null:' : `val:${String(rawVal)}`;
      const label = rawVal === null ? 'null' : String(rawVal);
      const entry = groups.get(mapKey);
      if (entry) entry.rows.push(row);
      else groups.set(mapKey, { label, rows: [row] });
    }
    const usedFilenames = new Set<string>();
    for (const { label, rows: groupRows } of groups.values()) {
      const safeVal = label.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '') || 'empty';
      let filename = `${safeCol}-${safeVal}.csv`;
      if (usedFilenames.has(filename)) {
        let idx = 2;
        while (usedFilenames.has(`${safeCol}-${safeVal}_${idx}.csv`)) idx += 1;
        filename = `${safeCol}-${safeVal}_${idx}.csv`;
      }
      usedFilenames.add(filename);
      zipMap[filename] = UTF8_ENCODER.encode(
        XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(sanitizeRowsForSpreadsheetExport(groupRows))),
      );
    }
  } else {
    const chunkSize = Math.max(1, Math.min(50000, Number(rawParams.chunkSize ?? 100) || 100));
    for (let i = 0; i < table.rows.length; i += chunkSize) {
      const slice = table.rows.slice(i, i + chunkSize);
      const partNum = String(Math.floor(i / chunkSize) + 1).padStart(3, '0');
      zipMap[`part-${partNum}.csv`] = UTF8_ENCODER.encode(
        XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(sanitizeRowsForSpreadsheetExport(slice))),
      );
    }
    if (Object.keys(zipMap).length === 0) {
      zipMap['part-001.csv'] = UTF8_ENCODER.encode('');
    }
  }

  return [
    buildZipOutputArtifact(
      `${jobId}-parts`,
      `${input.name.replace(/\.[^.]+$/, '')}-parts.zip`,
      zipMap,
    ),
  ];
};

async function sha256ShortHex(value: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', UTF8_ENCODER.encode(value));
  return Array.from(new Uint8Array(digest))
    .slice(0, 8)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export const runSpreadsheetPiiMask: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('PII Mask & Column Redactor requires a dataset input.');

  const table = await loadTableFromInput(input);
  const colsSpec = typeof rawParams.targetColumns === 'string' ? rawParams.targetColumns : '';
  const targets = colsSpec
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  const strategy = rawParams.strategy === 'drop' ? 'drop' : rawParams.strategy === 'sha256' ? 'sha256' : 'mask';

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Redacting sensitive columns locally' });
  const targetSet = new Set(targets);
  const outCols = strategy === 'drop' ? table.columns.filter((c) => !targetSet.has(c)) : table.columns;
  const outRows: TabularRow[] = [];

  for (const row of table.rows) {
    const next: TabularRow = {};
    for (const col of outCols) {
      const val = row[col];
      if (!targetSet.has(col) || val === null || val === undefined) {
        next[col] = val ?? null;
      } else if (strategy === 'sha256') {
        next[col] = await sha256ShortHex(String(val));
      } else {
        const s = String(val);
        next[col] = s.length <= 2 ? '**' : `${s[0]}***${s[s.length - 1]}`;
      }
    }
    outRows.push(next);
  }

  const csv = XLSX.utils.sheet_to_csv(XLSX.utils.json_to_sheet(sanitizeRowsForSpreadsheetExport(outRows)));
  const encoded = UTF8_ENCODER.encode(csv);
  return [
    {
      id: `${jobId}-pii`,
      filename: replaceExtension(input.name, 'csv'),
      mime: 'text/csv',
      bytes: toArrayBuffer(encoded),
      previewKind: 'table',
      previewData: {
        columns: outCols,
        rows: outRows.slice(0, PREVIEW_ROW_LIMIT),
        totalRowCount: outRows.length,
        truncated: outRows.length > PREVIEW_ROW_LIMIT,
        summaryText: `Applied "${strategy}" across ${targets.length} column(s) over ${outRows.length} rows.`,
      },
    },
  ];
};
