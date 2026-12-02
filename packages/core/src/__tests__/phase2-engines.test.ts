import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { deflateSync } from 'node:zlib';
import { createArchivesEngineApi } from '../domains/archives';
import { createDevTextEngineApi } from '../domains/dev-text';
import { createDocsEngineApi } from '../domains/docs';
import { createImagesEngineApi } from '../domains/images';
import { createPdfEngineApi } from '../domains/pdf';
import { createSpreadsheetsEngineApi } from '../domains/spreadsheets';
import { normalizeCellValue } from '../domains/spreadsheets/duckdb-types';
import { MemoryScratchAdapter } from '../storage/opfs';

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c ^= bytes[i]!;
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(tag: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = tag.charCodeAt(i);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

function createSolidPng(width: number, height: number): ArrayBuffer {
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA

  const rawRows = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 4);
    rawRows[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      rawRows[px] = 15;
      rawRows[px + 1] = 118;
      rawRows[px + 2] = 110;
      rawRows[px + 3] = 255;
    }
  }

  const idat = deflateSync(Buffer.from(rawRows));
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = makePngChunk('IHDR', ihdr);
  const c2 = makePngChunk('IDAT', new Uint8Array(idat));
  const c3 = makePngChunk('IEND', new Uint8Array(0));

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let off = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, off);
    off += part.length;
  }
  return out.buffer;
}

async function createSamplePdf(pageCount: number, title?: string): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  if (title) doc.setTitle(title);
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([400, 500]);
    page.drawText(`Sample Page ${i + 1}`, { x: 40, y: 420, size: 18 });
  }
  const bytes = await doc.save();
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

function createSampleXlsx(): ArrayBuffer {
  const wb = XLSX.utils.book_new();
  const s1 = XLSX.utils.json_to_sheet([
    { id: 1, name: 'Asha', role: 'eng' },
    { id: 2, name: 'Ravi', role: 'ops' },
  ]);
  const s2 = XLSX.utils.json_to_sheet([{ metric: 'latency', value: 42 }]);
  XLSX.utils.book_append_sheet(wb, s1, 'Team');
  XLSX.utils.book_append_sheet(wb, s2, 'Metrics');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

describe('Phase 2 Zero-Server Domain Engines (real fixtures)', () => {
  it('merges, splits, watermarks, compresses PDFs and embeds PNG images into PDF', async () => {
    const pdfApi = createPdfEngineApi(new MemoryScratchAdapter());
    const pdfA = await createSamplePdf(2, 'Confidential Draft');
    const pdfB = await createSamplePdf(1);

    const mergeRes = await pdfApi.runTool({
      jobId: 'pdf-m1',
      toolId: 'pdf-merge',
      inputs: [
        { id: '1', name: 'a.pdf', mime: 'application/pdf', bytes: pdfA },
        { id: '2', name: 'b.pdf', mime: 'application/pdf', bytes: pdfB },
      ],
      params: { outputName: 'combined.pdf', useObjectStreams: true },
    });
    const mergedPdf = mergeRes.outputs[0]!;
    expect(mergedPdf.mime).toBe('application/pdf');
    expect((await PDFDocument.load(mergedPdf.bytes!)).getPageCount()).toBe(3);

    const splitZipRes = await pdfApi.runTool({
      jobId: 'pdf-s1',
      toolId: 'pdf-split',
      inputs: [{ id: 'm', name: 'combined.pdf', mime: 'application/pdf', bytes: mergedPdf.bytes }],
      params: { pageRanges: '3, 1', splitMode: 'individual-zip' },
    });
    const zipEntries = unzipSync(new Uint8Array(splitZipRes.outputs[0]!.bytes!));
    expect(Object.keys(zipEntries)).toEqual(['page-003.pdf', 'page-001.pdf']);

    const watermarkRes = await pdfApi.runTool({
      jobId: 'pdf-w1',
      toolId: 'pdf-watermark',
      inputs: [{ id: 'a', name: 'a.pdf', mime: 'application/pdf', bytes: pdfA }],
      params: {
        watermarkText: 'PURNA',
        position: 'center-diagonal',
        opacity: 30,
        fontSize: 32,
        addPageNumbers: true,
      },
    });
    expect(watermarkRes.outputs[0]!.mime).toBe('application/pdf');

    const compressRes = await pdfApi.runTool({
      jobId: 'pdf-c1',
      toolId: 'pdf-compress',
      inputs: [{ id: 'a', name: 'a.pdf', mime: 'application/pdf', bytes: pdfA }],
      params: { stripMetadata: true, useObjectStreams: true },
    });
    const loadedClean = await PDFDocument.load(compressRes.outputs[0]!.bytes!);
    expect(loadedClean.getTitle()).toBeUndefined();

    const pngBytes = createSolidPng(32, 32);
    const imgToPdfRes = await pdfApi.runTool({
      jobId: 'pdf-i1',
      toolId: 'images-to-pdf',
      inputs: [{ id: 'img', name: 'tile.png', mime: 'image/png', bytes: pngBytes }],
      params: { pageSize: 'a4', margin: 20, outputName: 'scan.pdf' },
    });
    expect((await PDFDocument.load(imgToPdfRes.outputs[0]!.bytes!)).getPageCount()).toBe(1);
  });

  it('optimizes SVG via SVGO and converts/resizes real PNG via wasm-vips', async () => {
    const imagesApi = createImagesEngineApi(new MemoryScratchAdapter());
    const noisySvg =
      '<!-- editor comment --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><metadata>junk</metadata><rect x="0.000" y="0.000" width="50.000" height="50.000" fill="#0f766e"/></svg>';

    const svgRes = await imagesApi.runTool({
      jobId: 'svg-1',
      toolId: 'svg-optimize',
      inputs: [{ id: 's', name: 'mark.svg', mime: 'image/svg+xml', rawText: noisySvg }],
      params: { floatPrecision: 1, removeComments: true, removeViewBox: false, pretty: false },
    });
    const svgOut = new TextDecoder().decode(svgRes.outputs[0]!.bytes!);
    expect(svgOut).not.toContain('editor comment');
    expect(svgOut).toContain('viewBox');

    const pngBytes = createSolidPng(24, 24);
    const convertRes = await imagesApi.runTool({
      jobId: 'img-c1',
      toolId: 'image-convert',
      inputs: [{ id: 'p', name: 'tile.png', mime: 'image/png', bytes: pngBytes }],
      params: { targetFormat: 'webp', quality: 80, stripMetadata: true },
    });
    const webpOut = convertRes.outputs[0]!;
    expect(webpOut.mime).toBe('image/webp');
    expect(new TextDecoder().decode(new Uint8Array(webpOut.bytes!).subarray(0, 4))).toBe('RIFF');

    const avifRes = await imagesApi.runTool({
      jobId: 'img-avif',
      toolId: 'image-convert',
      inputs: [{ id: 'p', name: 'tile.png', mime: 'image/png', bytes: pngBytes }],
      params: { targetFormat: 'avif', quality: 75, stripMetadata: true },
    });
    const avifOut = avifRes.outputs[0]!;
    expect(avifOut.mime).toBe('image/avif');
    expect(avifOut.filename).toBe('tile.avif');
    expect(new TextDecoder().decode(new Uint8Array(avifOut.bytes!).subarray(4, 12))).toBe('ftypavif');

    const padRes = await imagesApi.runTool({
      jobId: 'img-pad',
      toolId: 'image-crop-pad',
      inputs: [{ id: 'p', name: 'tile.png', mime: 'image/png', bytes: pngBytes }],
      params: { mode: 'pad', aspectRatio: '16:9', padColor: '#112233' },
    });
    const padItems = (padRes.outputs[0]!.previewData as { items: Array<{ width: number; height: number }> }).items;
    expect(padItems[0]!.width).toBeGreaterThan(padItems[0]!.height);

    const exifRes = await imagesApi.runTool({
      jobId: 'img-e1',
      toolId: 'exif-inspector',
      inputs: [{ id: 'p', name: 'tile.png', mime: 'image/png', bytes: pngBytes }],
      params: { stripExif: true, quality: 90 },
    });
    expect(exifRes.outputs[0]!.previewKind).toBe('image');
  });

  it('converts XLSX <-> CSV <-> Parquet, cleans rows, splits sheets, and runs DuckDB SQL', async () => {
    const sheetsApi = createSpreadsheetsEngineApi(new MemoryScratchAdapter());
    const xlsxBytes = createSampleXlsx();

    const splitRes = await sheetsApi.runTool({
      jobId: 'sh-split',
      toolId: 'spreadsheet-merge-split',
      inputs: [{ id: 'x', name: 'book.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: xlsxBytes }],
      params: { operation: 'split-sheets-zip' },
    });
    const splitZip = unzipSync(new Uint8Array(splitRes.outputs[0]!.bytes!));
    expect(Object.keys(splitZip).sort()).toEqual(['Metrics.csv', 'Team.csv']);

    const csvRes = await sheetsApi.runTool({
      jobId: 'sh-csv',
      toolId: 'spreadsheet-convert',
      inputs: [{ id: 'x', name: 'book.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: xlsxBytes }],
      params: { targetFormat: 'csv', sheetName: 'Team' },
    });
    const csvText = new TextDecoder().decode(csvRes.outputs[0]!.bytes!);
    expect(csvText).toContain('Asha');

    const parquetRes = await sheetsApi.runTool({
      jobId: 'sh-pq',
      toolId: 'spreadsheet-convert',
      inputs: [{ id: 'c', name: 'team.csv', mime: 'text/csv', bytes: csvRes.outputs[0]!.bytes }],
      params: { targetFormat: 'parquet' },
    });
    const pqBytes = new Uint8Array(parquetRes.outputs[0]!.bytes!);
    expect(new TextDecoder().decode(pqBytes.subarray(0, 4))).toBe('PAR1');

    const sqlRes = await sheetsApi.runTool({
      jobId: 'sh-sql',
      toolId: 'duckdb-sql',
      inputs: [
        {
          id: 'pq',
          name: 'team.parquet',
          mime: 'application/vnd.apache.parquet',
          bytes: parquetRes.outputs[0]!.bytes,
        },
      ],
      params: {
        sql: "SELECT name, role FROM input WHERE role = 'eng';",
        outputFormat: 'json',
      },
    });
    const sqlJson = JSON.parse(new TextDecoder().decode(sqlRes.outputs[0]!.bytes!));
    expect(sqlJson).toEqual([{ name: 'Asha', role: 'eng' }]);

    const sqlAggRes = await sheetsApi.runTool({
      jobId: 'sh-sql-agg',
      toolId: 'duckdb-sql',
      inputs: [
        {
          id: 'pq',
          name: 'team.parquet',
          mime: 'application/vnd.apache.parquet',
          bytes: parquetRes.outputs[0]!.bytes,
        },
      ],
      params: {
        sql: 'SELECT COUNT(*) AS row_total FROM input;',
        outputFormat: 'json',
      },
    });
    expect(JSON.parse(new TextDecoder().decode(sqlAggRes.outputs[0]!.bytes!))).toEqual([
      { row_total: 2 },
    ]);

    const arrowMock = {
      [Symbol.for('isArrowBigNum')]: true,
      toJSON: () => '"240"',
      toString: () => '240',
    };
    expect(normalizeCellValue(arrowMock)).toBe(240);

    const dirtyCsv = 'email,name\n  a@purna.dev , Asha \n  a@purna.dev , Asha \n,\n';
    const cleanRes = await sheetsApi.runTool({
      jobId: 'sh-clean',
      toolId: 'data-clean-dedupe',
      inputs: [{ id: 'd', name: 'dirty.csv', mime: 'text/csv', rawText: dirtyCsv }],
      params: { keyColumns: 'email', trimWhitespace: true, dropEmptyRows: true, outputFormat: 'json' },
    });
    expect(JSON.parse(new TextDecoder().decode(cleanRes.outputs[0]!.bytes!))).toEqual([
      { email: 'a@purna.dev', name: 'Asha' },
    ]);
  });

  it('round-trips Markdown -> DOCX -> Markdown and HTML -> Markdown', async () => {
    const docsApi = createDocsEngineApi(new MemoryScratchAdapter());
    const mdSource = '# Purna Guide\n\nLocal **file** processing.\n\n- Fast\n- Private\n';

    const docxRes = await docsApi.runTool({
      jobId: 'doc-1',
      toolId: 'markdown-to-docx',
      inputs: [{ id: 'm', name: 'guide.md', mime: 'text/markdown', rawText: mdSource }],
      params: { title: 'Purna Guide', fontSizePt: 11 },
    });
    const docxOut = docxRes.outputs[0]!;
    expect(docxOut.mime).toBe(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );

    const mdRoundTrip = await docsApi.runTool({
      jobId: 'doc-2',
      toolId: 'docx-convert',
      inputs: [{ id: 'd', name: docxOut.filename, mime: docxOut.mime, bytes: docxOut.bytes }],
      params: { targetFormat: 'markdown' },
    });
    const extractedMd = new TextDecoder().decode(mdRoundTrip.outputs[0]!.bytes!);
    expect(extractedMd).toContain('Purna Guide');
    expect(extractedMd).toContain('**file**');
  });

  it('packs, inspects, selectively extracts ZIP archives, and chains across domains', async () => {
    const archivesApi = createArchivesEngineApi(new MemoryScratchAdapter());
    const pdfApi = createPdfEngineApi(new MemoryScratchAdapter());
    const devApi = createDevTextEngineApi(new MemoryScratchAdapter());
    const sheetsApi = createSpreadsheetsEngineApi(new MemoryScratchAdapter());

    // Chain 1: PNG -> PDF -> Watermark -> ZIP -> Inspect -> Selective Extract
    const pngBytes = createSolidPng(20, 20);
    const pdfRes = await pdfApi.runTool({
      jobId: 'chain-1a',
      toolId: 'images-to-pdf',
      inputs: [{ id: '1', name: 'pic.png', mime: 'image/png', bytes: pngBytes }],
      params: { pageSize: 'fit', margin: 8, outputName: 'pic.pdf' },
    });
    const wmRes = await pdfApi.runTool({
      jobId: 'chain-1b',
      toolId: 'pdf-watermark',
      inputs: [{ id: '2', name: 'pic.pdf', mime: 'application/pdf', bytes: pdfRes.outputs[0]!.bytes }],
      params: { watermarkText: 'STAMP', position: 'bottom-center', opacity: 40, fontSize: 18, addPageNumbers: true },
    });
    const zipRes = await archivesApi.runTool({
      jobId: 'chain-1c',
      toolId: 'archive-create',
      inputs: [
        { id: '3', name: wmRes.outputs[0]!.filename, mime: 'application/pdf', bytes: wmRes.outputs[0]!.bytes },
        { id: '4', name: 'notes.txt', mime: 'text/plain', rawText: 'hello archive' },
      ],
      params: { archiveName: 'bundle.zip', level: 6 },
    });
    const inspectRes = await archivesApi.runTool({
      jobId: 'chain-1d',
      toolId: 'archive-inspector',
      inputs: [{ id: '5', name: 'bundle.zip', mime: 'application/zip', bytes: zipRes.outputs[0]!.bytes }],
      params: { filterPattern: '' },
    });
    if (inspectRes.outputs[0]!.previewKind === 'archive') {
      expect(inspectRes.outputs[0]!.previewData.totalEntries).toBe(2);
    }
    const extractSingle = await archivesApi.runTool({
      jobId: 'chain-1e',
      toolId: 'archive-extract',
      inputs: [{ id: '6', name: 'bundle.zip', mime: 'application/zip', bytes: zipRes.outputs[0]!.bytes }],
      params: { filterPattern: 'notes.txt' },
    });
    expect(extractSingle.outputs).toHaveLength(1);
    expect(new TextDecoder().decode(extractSingle.outputs[0]!.bytes!)).toBe('hello archive');

    // Chain 2: XLSX -> CSV -> DuckDB SQL -> JSON -> Data Formatter (YAML)
    const xlsxBytes = createSampleXlsx();
    const csvRes = await sheetsApi.runTool({
      jobId: 'chain-2a',
      toolId: 'spreadsheet-convert',
      inputs: [{ id: 'x', name: 'book.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', bytes: xlsxBytes }],
      params: { targetFormat: 'csv', sheetName: 'Team' },
    });
    const sqlRes = await sheetsApi.runTool({
      jobId: 'chain-2b',
      toolId: 'duckdb-sql',
      inputs: [{ id: 'c', name: 'team.csv', mime: 'text/csv', bytes: csvRes.outputs[0]!.bytes }],
      params: { sql: 'SELECT id, name FROM input ORDER BY id DESC;', outputFormat: 'json' },
    });
    const fmtRes = await devApi.runTool({
      jobId: 'chain-2c',
      toolId: 'data-formatter',
      inputs: [{ id: 'j', name: 'result.json', mime: 'application/json', bytes: sqlRes.outputs[0]!.bytes }],
      params: { targetFormat: 'yaml', mode: 'pretty', indent: 2, sortKeys: true },
    });
    const finalYaml = new TextDecoder().decode(fmtRes.outputs[0]!.bytes!);
    expect(finalYaml).toContain('name: Ravi');
  }, 25000);
});
