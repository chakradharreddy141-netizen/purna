import { PDFDocument, StandardFonts } from 'pdf-lib';
import { runMarkdownToDocx } from './domains/docs';
import { runPdfMerge } from './domains/pdf';
import { runSpreadsheetConvert } from './domains/spreadsheets';
import { runChecksumVerifier } from './tools/checksum-verifier';
import { toArrayBuffer } from './tools/runner';

interface BenchmarkRow {
  workload: string;
  inputBytes: number;
  outputBytes: number;
  medianMs: number;
  rssMb: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return Math.round((sorted[mid] ?? 0) * 100) / 100;
}

async function createSamplePdf(pages: number, label: string): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i += 1) {
    const page = doc.addPage([612, 792]);
    page.drawText(`${label} page ${i + 1}`, { x: 72, y: 700, size: 18, font });
  }
  return toArrayBuffer(await doc.save());
}

async function measure(workload: string, iterations: number, fn: () => Promise<{ inBytes: number; outBytes: number }>): Promise<BenchmarkRow> {
  await fn();
  const samples: number[] = [];
  let lastIn = 0;
  let lastOut = 0;
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    const res = await fn();
    samples.push(performance.now() - start);
    lastIn = res.inBytes;
    lastOut = res.outBytes;
  }
  return {
    workload,
    inputBytes: lastIn,
    outputBytes: lastOut,
    medianMs: median(samples),
    rssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10,
  };
}

async function main() {
  const pdfA = await createSamplePdf(10, 'Document Alpha');
  const pdfB = await createSamplePdf(10, 'Document Beta');
  const mdText = '# System Design Brief\n\n'.concat(
    Array.from({ length: 120 }, (_, i) => `1. Section ${i + 1}: Zero-server worker isolation preserves file privacy across every step.\n`).join('\n'),
  );
  const mdBytes = toArrayBuffer(new TextEncoder().encode(mdText));
  const csvHeader = 'id,region,amount,status\n';
  const csvRows = Array.from({ length: 2000 }, (_, i) => `${i + 1},ap-south,${(i * 17.5).toFixed(2)},ok`).join('\n');
  const csvBytes = toArrayBuffer(new TextEncoder().encode(csvHeader + csvRows));
  const bin1Mb = new Uint8Array(1024 * 1024);
  for (let i = 0; i < bin1Mb.length; i += 1) bin1Mb[i] = i & 0xff;
  const binBuffer = toArrayBuffer(bin1Mb);

  const results: BenchmarkRow[] = [];

  results.push(
    await measure('pdf-merge (2x10 pages)', 5, async () => {
      const out = await runPdfMerge(
        'bench-pdf',
        [
          { id: 'a', name: 'alpha.pdf', mime: 'application/pdf', bytes: pdfA },
          { id: 'b', name: 'beta.pdf', mime: 'application/pdf', bytes: pdfB },
        ],
        { outputName: 'merged.pdf' },
      );
      return { inBytes: pdfA.byteLength + pdfB.byteLength, outBytes: out[0]?.bytes?.byteLength ?? 0 };
    }),
  );

  results.push(
    await measure('markdown-to-docx (120 sections)', 5, async () => {
      const out = await runMarkdownToDocx(
        'bench-docx',
        [{ id: 'm', name: 'brief.md', mime: 'text/markdown', bytes: mdBytes }],
        {},
      );
      return { inBytes: mdBytes.byteLength, outBytes: out[0]?.bytes?.byteLength ?? 0 };
    }),
  );

  results.push(
    await measure('spreadsheet-convert (2000-row CSV -> Parquet via DuckDB)', 3, async () => {
      const out = await runSpreadsheetConvert(
        'bench-parquet',
        [{ id: 'c', name: 'rows.csv', mime: 'text/csv', bytes: csvBytes }],
        { targetFormat: 'parquet' },
      );
      return { inBytes: csvBytes.byteLength, outBytes: out[0]?.bytes?.byteLength ?? 0 };
    }),
  );

  results.push(
    await measure('checksum-verifier (1 MiB SHA-256 + SHA-512 + SHA-1)', 5, async () => {
      const out = await runChecksumVerifier(
        'bench-hash',
        [{ id: 'h', name: 'blob.bin', mime: 'application/octet-stream', bytes: binBuffer }],
        {},
      );
      return { inBytes: binBuffer.byteLength, outBytes: out[0]?.bytes?.byteLength ?? 0 };
    }),
  );

  process.stdout.write(
    `${JSON.stringify({ nodeVersion: process.version, platform: process.platform, arch: process.arch, benchmarks: results }, null, 2)}\n`,
  );
}

void main();
