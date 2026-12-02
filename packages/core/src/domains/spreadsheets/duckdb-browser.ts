import * as duckdb from '@duckdb/duckdb-wasm';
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

let dbPromise: Promise<duckdb.AsyncDuckDB> | null = null;

async function getBrowserDuckDb(): Promise<duckdb.AsyncDuckDB> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const bundles: duckdb.DuckDBBundles = {
        mvp: {
          mainModule: '/wasm/duckdb/duckdb-mvp.wasm',
          mainWorker: '/wasm/duckdb/duckdb-browser-mvp.worker.js',
        },
        eh: {
          mainModule: '/wasm/duckdb/duckdb-eh.wasm',
          mainWorker: '/wasm/duckdb/duckdb-browser-eh.worker.js',
        },
      };
      const bundle = await duckdb.selectBundle(bundles);
      if (!bundle.mainWorker) {
        throw new Error('DuckDB-Wasm worker bundle could not be selected.');
      }
      const worker = new Worker(bundle.mainWorker);
      const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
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
  const db = await getBrowserDuckDb();
  const conn = await db.connect();
  const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const safeBase = (inputFile.filename.split(/[\\/]/).pop() || 'input').replace(/[^A-Za-z0-9._-]/g, '_');
  const uniqueInputName = `purna_in_${tag}_${safeBase}`;
  let uniqueOutName: string | null = null;

  try {
    await db.registerFileBuffer(uniqueInputName, inputFile.bytes);
    const sourceExpr = buildSourceRelationSql({ ...inputFile, filename: uniqueInputName });
    await conn.query(`CREATE OR REPLACE TEMP VIEW input AS SELECT * FROM ${sourceExpr}`);

    if (exportFormat === 'parquet' || exportFormat === 'csv') {
      uniqueOutName = `purna_out_${tag}.${exportFormat}`;
      const copySql =
        exportFormat === 'parquet'
          ? `COPY (${cleanSql}) TO '${uniqueOutName}' (FORMAT PARQUET)`
          : `COPY (${cleanSql}) TO '${uniqueOutName}' (HEADER, DELIMITER ',')`;
      await conn.query(copySql);
      const exportBytes = new Uint8Array(await db.copyFileToBuffer(uniqueOutName));

      const previewTable = await conn.query(
        `SELECT * FROM (${cleanSql}) AS _purna_preview LIMIT ${DUCKDB_PREVIEW_ROW_LIMIT}`,
      );
      const { columns, rows } = mapArrowTableRows(previewTable);
      const countTable = await conn.query(`SELECT COUNT(*) AS cnt FROM (${cleanSql}) AS _purna_count`);
      const countRow = countTable.toArray()[0] as { toJSON(): Record<string, unknown> } | undefined;
      const totalRowCount = Number(normalizeCellValue(countRow?.toJSON().cnt) ?? rows.length) || rows.length;

      return {
        columns,
        rows,
        totalRowCount,
        exportBytes,
      };
    }

    const table = await conn.query(cleanSql);
    const { columns, rows } = mapArrowTableRows(table);

    return {
      columns,
      rows,
      totalRowCount: rows.length,
    };
  } finally {
    await conn.close();
    for (const p of [uniqueInputName, uniqueOutName]) {
      if (!p) continue;
      try {
        await db.dropFile(p);
      } catch {
        // Ignore cleanup errors for missing temp buffer
      }
    }
  }
}
