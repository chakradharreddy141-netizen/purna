import { build } from 'esbuild';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const outWorkersDir = path.resolve('public/workers');
const outWasmDir = path.resolve('public/wasm');
fs.mkdirSync(outWorkersDir, { recursive: true });
fs.mkdirSync(outWasmDir, { recursive: true });

const workers = [
  { entry: 'src/workers/local-engine.worker.ts', out: 'local-engine.js' },
  { entry: 'src/workers/pdf-engine.worker.ts', out: 'pdf-engine.js' },
  { entry: 'src/workers/images-engine.worker.ts', out: 'images-engine.js' },
  { entry: 'src/workers/spreadsheets-engine.worker.ts', out: 'spreadsheets-engine.js' },
  { entry: 'src/workers/docs-engine.worker.ts', out: 'docs-engine.js' },
  { entry: 'src/workers/archives-engine.worker.ts', out: 'archives-engine.js' },
  { entry: 'src/workers/ebooks-engine.worker.ts', out: 'ebooks-engine.js' },
  { entry: 'src/workers/fonts-engine.worker.ts', out: 'fonts-engine.js' },
  { entry: 'src/workers/media-engine.worker.ts', out: 'media-engine.js' },
  { entry: 'src/workers/ai-engine.worker.ts', out: 'ai-engine.js' },
];

await Promise.all(
  workers.map((w) =>
    build({
      entryPoints: [w.entry],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      conditions: ['browser', 'module', 'import', 'default'],
      target: 'es2022',
      minify: true,
      sourcemap: false,
      external: ['fs', 'path', 'module', 'worker_threads', 'os', 'crypto', 'perf_hooks', 'canvas'],
      outfile: path.join(outWorkersDir, w.out),
    }),
  ),
);

function copyAssets(srcDir, destSubdir, files) {
  const destDir = path.join(outWasmDir, destSubdir);
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of files) {
    const src = path.join(srcDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(destDir, file));
    }
  }
}

const pdfjsWorkerFile = require.resolve('pdfjs-dist/legacy/build/pdf.worker.min.mjs');
copyAssets(path.dirname(pdfjsWorkerFile), 'pdf', ['pdf.worker.min.mjs']);

const duckdbDist = path.dirname(require.resolve('@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm'));
copyAssets(duckdbDist, 'duckdb', [
  'duckdb-mvp.wasm',
  'duckdb-browser-mvp.worker.js',
  'duckdb-eh.wasm',
  'duckdb-browser-eh.worker.js',
]);

const vipsEntry = require.resolve('wasm-vips');
copyAssets(path.dirname(vipsEntry), 'vips', [
  'vips-es6.js',
  'vips.wasm',
  'vips-heif.wasm',
  'vips-resvg.wasm',
]);

const ffmpegSingleDir = path.dirname(require.resolve('@ffmpeg/core'));
copyAssets(ffmpegSingleDir, 'ffmpeg', ['ffmpeg-core.js', 'ffmpeg-core.wasm']);

const ffmpegMtDir = path.dirname(require.resolve('@ffmpeg/core-mt'));
copyAssets(ffmpegMtDir, 'ffmpeg-mt', [
  'ffmpeg-core.js',
  'ffmpeg-core.wasm',
  'ffmpeg-core.worker.js',
]);

const tesseractWorkerPath = require.resolve('tesseract.js/dist/worker.min.js');
copyAssets(path.dirname(tesseractWorkerPath), 'tesseract', ['worker.min.js']);

const tesseractCoreDir = path.dirname(require.resolve('tesseract.js-core/package.json'));
copyAssets(tesseractCoreDir, 'tesseract', [
  'tesseract-core.wasm.js',
  'tesseract-core-simd.wasm.js',
  'tesseract-core-relaxedsimd.wasm.js',
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
]);

const tesseractEngPkgDir = path.dirname(require.resolve('@tesseract.js-data/eng/package.json'));
copyAssets(path.join(tesseractEngPkgDir, '4.0.0'), 'tesseract/lang', ['eng.traineddata.gz']);
