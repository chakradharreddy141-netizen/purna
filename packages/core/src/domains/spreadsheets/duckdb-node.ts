import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  buildSourceRelationSql,
  normalizeCellValue,
  stripTrailingSemicolon,
  type DuckDbInputFile,
  type DuckDbQueryResult,
  type TabularRow,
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
    })();
  }
  return dbPromise;
}

export async function executeDuckDbQuery(
  inputFile: DuckDbInputFile,
  sql: string,
  exportFormat?: 'parquet' | 'csv',
): Promise<DuckDbQueryResult> {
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

    const cleanSql = stripTrailingSemicolon(sql) || 'SELECT * FROM input';
    const table = conn.query(cleanSql);
    const columns = table.schema.fields.map((f: { name: string }) => f.name);
    const rawRows = table.toArray();
    const rows: TabularRow[] = rawRows.map((rowObj: { toJSON(): Record<string, unknown> }) => {
      const json = rowObj.toJSON();
      const out: TabularRow = {};
      for (const col of columns) {
        out[col] = normalizeCellValue(json[col]);
      }
      return out;
    });

    let exportBytes: Uint8Array | undefined;
    if (exportFormat === 'parquet' || exportFormat === 'csv') {
      uniqueOutName = `purna_out_${tag}.${exportFormat}`;
      const copySql =
        exportFormat === 'parquet'
          ? `COPY (${cleanSql}) TO '${uniqueOutName}' (FORMAT PARQUET)`
          : `COPY (${cleanSql}) TO '${uniqueOutName}' (HEADER, DELIMITER ',')`;
      conn.query(copySql);
      exportBytes = new Uint8Array(db.copyFileToBuffer(uniqueOutName));
    }

    return {
      columns,
      rows,
      totalRowCount: rows.length,
      exportBytes,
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
