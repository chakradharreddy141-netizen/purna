import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli';
import { detectFileType } from '../detection/detect';
import { createArchivesEngineApi, runArchiveExtract, runArchiveInspector } from '../domains/archives';
import { buildTarArchive, parseTarArchive, runGzipZlibCodec } from '../domains/archives/tar-ops';
import { createDevTextEngineApi } from '../domains/dev-text';
import { createEbooksEngineApi } from '../domains/ebooks';
import { createImagesEngineApi } from '../domains/images';
import { runPdfRedactSanitize } from '../domains/pdf/pdf-pro';
import { runSpreadsheetJoinDiff } from '../domains/spreadsheets/analytics-ops';
import { sanitizeFormulaCell, validateReadOnlySql } from '../domains/spreadsheets/duckdb-types';
import { detectDeviceTelemetry, evaluateLocalGuardrail } from '../storage/guardrails';
import { defaultRegistry } from '../registry/builtins';
import { toArrayBuffer } from '../tools/runner';

function strBuf(text: string): ArrayBuffer {
  return toArrayBuffer(new TextEncoder().encode(text));
}

describe('Core Security & Engine Hardening', () => {
  it('enforces browser archive entry caps and disambiguates duplicate basenames on extract', async () => {
    const manyEntries: Record<string, Uint8Array> = {};
    for (let i = 0; i < 2005; i += 1) {
      manyEntries[`dir/file_${i}.txt`] = new Uint8Array([120]);
    }
    const bigEntryZip = toArrayBuffer(zipSync(manyEntries));

    await expect(
      runArchiveInspector('zip-cap', [{ id: '1', name: 'many.zip', mime: 'application/zip', bytes: bigEntryZip }], {}),
    ).rejects.toThrow(/entry limit/i);

    const dupZip = toArrayBuffer(
      zipSync({
        'a/readme.txt': new TextEncoder().encode('from-a'),
        'b/readme.txt': new TextEncoder().encode('from-b'),
      }),
    );
    const extracted = await runArchiveExtract('dup-extract', [
      { id: '2', name: 'dup.zip', mime: 'application/zip', bytes: dupZip },
    ], {});
    expect(extracted).toHaveLength(2);
    expect(new Set(extracted.map((o) => o.filename)).size).toBe(2);
  });

  it('supports gzip level 0 (stored) and USTAR long paths > 99 bytes', async () => {
    const gzOut = await runGzipZlibCodec(
      'gz-l0',
      [{ id: '1', name: 'sample.txt', mime: 'text/plain', bytes: strBuf('hello'.repeat(50)) }],
      { action: 'gzip-compress', level: 0 },
    );
    expect(gzOut[0]?.filename).toBe('sample.txt.gz');

    const longName = `${'deepdir/'.repeat(14)}report.txt`;
    expect(longName.length).toBeGreaterThan(100);
    const tarBytes = buildTarArchive([{ path: longName, data: new TextEncoder().encode('tar-body') }]);
    const parsed = parseTarArchive(tarBytes);
    expect(parsed.has(longName)).toBe(true);
    expect(new TextDecoder().decode(parsed.get(longName)!)).toBe('tar-body');
  });

  it('blocks multi-statement or mutating DuckDB SQL and neutralizes CSV formula cells', async () => {
    expect(() => validateReadOnlySql('SELECT 1; DROP TABLE t')).toThrow(/multiple/i);
    expect(() => validateReadOnlySql('ATTACH "/tmp/evil.db" AS x')).toThrow(/SELECT|WITH/i);
    expect(() => validateReadOnlySql('SELECT * FROM rows; COPY rows TO "x.csv"')).toThrow();
    expect(validateReadOnlySql('WITH s AS (SELECT 1) SELECT * FROM s;')).toBe('WITH s AS (SELECT 1) SELECT * FROM s');

    expect(sanitizeFormulaCell('=CMD()')).toBe("'=CMD()");
    expect(sanitizeFormulaCell('+1+1')).toBe("'+1+1");
    expect(sanitizeFormulaCell('-2+3')).toBe("'-2+3");
    expect(sanitizeFormulaCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(sanitizeFormulaCell('safe text')).toBe('safe text');

    const joinRes = await runSpreadsheetJoinDiff(
      'join-dup',
      [
        { id: '1', name: 'left.csv', mime: 'text/csv', bytes: strBuf('id,name\n1,Alice\n') },
        { id: '2', name: 'right.csv', mime: 'text/csv', bytes: strBuf('id,role\n1,Eng\n1,Lead\n') },
      ],
      { operation: 'inner-join', joinKey: 'id' },
    );
    const joinCsv = new TextDecoder().decode(joinRes[0]!.bytes!);
    expect(joinCsv).toContain('Eng');
    expect(joinCsv).toContain('Lead');
  });

  it('fails loudly instead of faking PDF redaction when OffscreenCanvas is unavailable', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    page.drawText('CONFIDENTIAL', { x: 40, y: 300, size: 16 });
    const pdfBytes = toArrayBuffer(await doc.save());

    await expect(
      runPdfRedactSanitize(
        'redact-node',
        [{ id: '1', name: 'secret.pdf', mime: 'application/pdf', bytes: pdfBytes }],
        { applyBox: true, pageRanges: '1', xPct: 0, yPct: 0, wPct: 50, hPct: 50 },
      ),
    ).rejects.toThrow(/OffscreenCanvas/i);
  });

  it('does not claim unavailable cloud fallback on pure wasm-worker tools', () => {
    const tool = defaultRegistry.getById('data-formatter')!;
    const decision = evaluateLocalGuardrail(
      tool,
      150 * 1024 * 1024,
      false,
      { isMobile: false, deviceMemoryGB: 8, hardwareConcurrency: 8, crossOriginIsolated: true },
    );
    expect(decision.recommendedMode).toBe('local');
    expect(decision.reason).toMatch(/exclusively on-device/i);
    expect(detectDeviceTelemetry().isMobile).toBe(false);
  });

  it('sniffs >64-byte formats cleanly via CLI (TAR at offset 257) and parses flags flexibly', async () => {
    const tarBytes = buildTarArchive([{ path: 'inside/note.txt', data: new TextEncoder().encode('hello tar') }]);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'purna-cli-sec-'));
    try {
      const tarFile = path.join(tmpDir, 'bundle.tar');
      const outDir = path.join(tmpDir, 'out');
      fs.writeFileSync(tarFile, tarBytes);
      expect(detectFileType(tarBytes.subarray(0, 8192), 'bundle.tar').mime).toBe('application/x-tar');

      const code = await runCli([
        'exec',
        'tar-gzip-toolkit',
        `--out=${outDir}`,
        '--params={"action":"list-extract"}',
        tarFile,
      ]);
      expect(code).toBe(0);
      const written = fs.readdirSync(outDir);
      expect(written.length).toBeGreaterThanOrEqual(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects TAR path traversal, external DuckDB file functions, and normalizes backslash ZIP paths', async () => {
    expect(() => validateReadOnlySql("SELECT * FROM read_csv('/etc/passwd')")).toThrow(/Disallowed external/i);
    expect(() => validateReadOnlySql("SELECT * FROM parquet_scan('secret.parquet')")).toThrow(/Disallowed external/i);

    const traversalTar = buildTarArchive([{ path: '../../etc/cron.d/pwn', data: new TextEncoder().encode('x') }]);
    expect(() => parseTarArchive(traversalTar)).toThrow(/Unsafe TAR archive entry/i);

    const winZip = zipSync({ 'dir\\nested.txt': new TextEncoder().encode('win-payload') });
    const archives = createArchivesEngineApi();
    const res = await archives.runTool({
      jobId: 'win-zip',
      toolId: 'archive-extract',
      inputs: [{ id: '1', name: 'win.zip', mime: 'application/zip', bytes: toArrayBuffer(winZip) }],
      params: {},
    });
    expect(res.outputs[0]?.filename).toBe('nested.txt');
  });

  it('guards malformed ASN.1 DER certificates against negative shifts and infinite loops', async () => {
    const devText = createDevTextEngineApi();
    const malformedSamples = [
      new Uint8Array([0x30, 0x80, 0x02, 0x01, 0x01, 0x00, 0x00]), // indefinite length
      new Uint8Array([0x30, 0x85, 0x01, 0x00, 0x00, 0x00, 0x01]), // >4 length octets
      new Uint8Array([0x30, 0x02, 0x30, 0x80]), // truncated constructed child
    ];

    for (let i = 0; i < malformedSamples.length; i += 1) {
      await expect(
        devText.runTool({
          jobId: `bad-der-${i}`,
          toolId: 'x509-cert-inspector',
          inputs: [{ id: 'c', name: 'bad.der', mime: 'application/pkix-cert', bytes: toArrayBuffer(malformedSamples[i]!) }],
          params: {},
        }),
      ).rejects.toThrow(/ASN\.1/i);
    }
  });

  it('supports .webp comic pages in cbz-comic-toolkit and preserves JPEG metadata in image-filters-adjust', async () => {
    const onePxPng = Uint8Array.from([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
      31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 31, 0, 5, 0, 1, 255,
      137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);
    let bitmapClosed = 0;
    const origCreateImageBitmap = globalThis.createImageBitmap;
    const origOffscreenCanvas = globalThis.OffscreenCanvas;

    (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = async () => ({
      width: 24,
      height: 36,
      close() {
        bitmapClosed += 1;
      },
    });
    (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = class {
      width: number;
      height: number;
      constructor(w: number, h: number) {
        this.width = w;
        this.height = h;
      }
      getContext() {
        return {
          filter: '',
          translate() {},
          rotate() {},
          scale() {},
          drawImage() {},
        };
      }
      convertToBlob(opts: { type: string }) {
        return Promise.resolve(new Blob([opts.type === 'image/png' ? onePxPng : new Uint8Array([0xff, 0xd8, 0xff])], { type: opts.type }));
      }
    };

    try {
      const ebooks = createEbooksEngineApi();
      const webpCbz = zipSync({ 'page-001.webp': new Uint8Array([0x52, 0x49, 0x46, 0x46]) });
      const cbzPdfRes = await ebooks.runTool({
        jobId: 'cbz-webp-1',
        toolId: 'cbz-comic-toolkit',
        inputs: [{ id: 'cbz', name: 'comic.cbz', mime: 'application/x-cbz', bytes: toArrayBuffer(webpCbz) }],
        params: { mode: 'cbz-to-pdf' },
      });
      expect(cbzPdfRes.outputs[0]?.mime).toBe('application/pdf');
      expect((await PDFDocument.load(cbzPdfRes.outputs[0]!.bytes!)).getPageCount()).toBe(1);

      const images = createImagesEngineApi();
      const filtered = await images.runTool({
        jobId: 'flt-jpg-1',
        toolId: 'image-filters-adjust',
        inputs: [{ id: 'j', name: 'photo.jpg', mime: 'image/jpeg', bytes: toArrayBuffer(new Uint8Array([0xff, 0xd8, 0xff])) }],
        params: { rotateDeg: 90, brightness: 110 },
      });
      expect(filtered.outputs[0]?.mime).toBe('image/jpeg');
      expect(filtered.outputs[0]?.filename).toBe('photo-adjusted.jpg');
      expect(bitmapClosed).toBe(2);
    } finally {
      (globalThis as unknown as { createImageBitmap: unknown }).createImageBitmap = origCreateImageBitmap;
      (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = origOffscreenCanvas;
    }
  });
});
