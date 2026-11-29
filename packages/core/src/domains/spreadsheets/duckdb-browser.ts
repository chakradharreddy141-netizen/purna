import * as duckdb from '@duckdb/duckdb-wasm';
import {
  buildSourceRelationSql,
  normalizeCellValue,
  stripTrailingSemicolon,
  type DuckDbInputFile,
  type DuckDbQueryResult,
  type TabularRow,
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
    })();
  }
  return dbPromise;
}

export async function executeDuckDbQuery(
  inputFile: DuckDbInputFile,
  sql: string,
  exportFormat?: 'parquet' | 'csv',
): Promise<DuckDbQueryResult> {
  const db = await getBrowserDuckDb();
  const conn = await db.connect();

  try {
    await db.registerFileBuffer(inputFile.filename, inputFile.bytes);
    const sourceExpr = buildSourceRelationSql(inputFile);
    await conn.query(`CREATE OR REPLACE TEMP VIEW input AS SELECT * FROM ${sourceExpr}`);

    const cleanSql = stripTrailingSemicolon(sql) || 'SELECT * FROM input';
    const table = await conn.query(cleanSql);
    const columns = table.schema.fields.map((f) => f.name);
    const rawRows = table.toArray();
    const rows: TabularRow[] = rawRows.map((rowObj) => {
      const json = (rowObj as { toJSON(): Record<string, unknown> }).toJSON();
      const out: TabularRow = {};
      for (const col of columns) {
        out[col] = normalizeCellValue(json[col]);
      }
      return out;
    });

    let exportBytes: Uint8Array | undefined;
    if (exportFormat === 'parquet') {
      const outFile = `out_${Date.now()}.parquet`;
      await conn.query(`COPY (${cleanSql}) TO '${outFile}' (FORMAT PARQUET)`);
      exportBytes = new Uint8Array(await db.copyFileToBuffer(outFile));
      await db.dropFile(outFile);
    } else if (exportFormat === 'csv') {
      const outFile = `out_${Date.now()}.csv`;
      await conn.query(`COPY (${cleanSql}) TO '${outFile}' (HEADER, DELIMITER ',')`);
      exportBytes = new Uint8Array(await db.copyFileToBuffer(outFile));
      await db.dropFile(outFile);
    }

    return {
      columns,
      rows,
      totalRowCount: rows.length,
      exportBytes,
    };
  } finally {
    await conn.close();
    try {
      await db.dropFile(inputFile.filename);
    } catch {
      // Ignore cleanup errors for missing temp buffer
    }
  }
}
