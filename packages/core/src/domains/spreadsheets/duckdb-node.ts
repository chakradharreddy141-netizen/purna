import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  buildSourceRelationSql,
  DUCKDB_PREVIEW_ROW_LIMIT,
  mapArrowTableRows,
  normalizeCellValue,
  validateReadOnlySql,
  type DuckDbInputFile,
  type DuckDbQueryOptions,
  type DuckDbQueryResult,
} from './duckdb-types';

const require = createRequire(import.meta.url);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let dbPromise: Promise<any> | null = null;

async function getNodeDuckDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const duckdb = require('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs');
      const dist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-node-blocking.cjs'));
      const bundles = {
        mvp: {
          mainModule: path.join(dist, 'duckdb-mvp.wasm'),
          mainWorker: path.join(dist, 'duckdb-node-mvp.worker.cjs'),
        },
        eh: {
          mainModule: path.join(dist, 'duckdb-eh.wasm'),
          mainWorker: path.join(dist, 'duckdb-node-eh.worker.cjs'),
        },
      };
      const db = await duckdb.createDuckDB(
        bundles,
        new duckdb.VoidLogger(),
        duckdb.NODE_RUNTIME,
      );
      await db.instantiate(() => {});
      db.open({});
      return db;
    })().catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

export async function executeDuckDbQuery(
  inputFile: DuckDbInputFile,
  sql: string,
  exportFormat?: 'parquet' | 'csv',
  options?: DuckDbQueryOptions,
): Promise<DuckDbQueryResult> {
  const cleanSql = validateReadOnlySql(sql, options);
  const db = await getNodeDuckDb();
  const conn = db.connect();
  const tag = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const safeBase = path.basename(inputFile.filename).replace(/[^A-Za-z0-9._-]/g, '_');
  const uniqueInputName = `purna_in_${tag}_${safeBase}`;
  let uniqueOutName: string | null = null;

  try {
    db.registerFileBuffer(uniqueInputName, inputFile.bytes);
    const sourceExpr = buildSourceRelationSql({ ...inputFile, filename: uniqueInputName });
    conn.query(`CREATE OR REPLACE TEMP VIEW input AS SELECT * FROM ${sourceExpr}`);

    if (exportFormat === 'parquet' || exportFormat === 'csv') {
      uniqueOutName = `purna_out_${tag}.${exportFormat}`;
      const copySql =
        exportFormat === 'parquet'
          ? `COPY (${cleanSql}) TO '${uniqueOutName}' (FORMAT PARQUET)`
          : `COPY (${cleanSql}) TO '${uniqueOutName}' (HEADER, DELIMITER ',')`;
      conn.query(copySql);
      const exportBytes = new Uint8Array(db.copyFileToBuffer(uniqueOutName));

      const previewTable = conn.query(
        `SELECT * FROM (${cleanSql}) AS _purna_preview LIMIT ${DUCKDB_PREVIEW_ROW_LIMIT}`,
      );
      const { columns, rows } = mapArrowTableRows(previewTable);
      const countTable = conn.query(`SELECT COUNT(*) AS cnt FROM (${cleanSql}) AS _purna_count`);
      const countRow = countTable.toArray()[0] as { toJSON(): Record<string, unknown> } | undefined;
      const totalRowCount = Number(normalizeCellValue(countRow?.toJSON().cnt) ?? rows.length) || rows.length;

      return {
        columns,
        rows,
        totalRowCount,
        exportBytes,
      };
    }

    const table = conn.query(cleanSql);
    const { columns, rows } = mapArrowTableRows(table);

    return {
      columns,
      rows,
      totalRowCount: rows.length,
    };
  } finally {
    conn.close();
    for (const p of [uniqueInputName, uniqueOutName]) {
      if (!p) continue;
      try {
        db.dropFile(p);
      } catch {
        // Ignore cleanup errors for missing temp buffer
      }
      try {
        fs.rmSync(path.resolve(p), { force: true });
      } catch {
        // Ignore filesystem cleanup errors
      }
    }
  }
}
