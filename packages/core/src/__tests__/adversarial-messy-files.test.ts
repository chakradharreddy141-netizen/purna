import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { runCli } from '../cli';
import { runArchiveExtract, runArchiveInspector } from '../domains/archives';
import { runMarkdownToDocx } from '../domains/docs/docx-ops';
import { runPdfMerge } from '../domains/pdf';
import { runPdfExtractText } from '../domains/pdf/pdf-pro';
import { runDataCleanDedupe, runSpreadsheetConvert } from '../domains/spreadsheets';
import { defaultRegistry } from '../registry/builtins';
import { resolveToolTier } from '../registry/schema';
import { runDataFormatter } from '../tools/data-formatter';
import { toArrayBuffer } from '../tools/runner';

function strToBuf(text: string): ArrayBuffer {
  return toArrayBuffer(new TextEncoder().encode(text));
}

describe('Adversarial & messy real-world inputs', () => {
  it('fails gracefully on corrupt or truncated ZIP archives without hanging', async () => {
    const truncatedZip = toArrayBuffer(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x13]));
    await expect(
      runArchiveInspector('bad-zip-inspect', [
        { id: '1', name: 'corrupt.zip', mime: 'application/zip', bytes: truncatedZip },
      ], {}),
    ).rejects.toThrow();

    await expect(
      runArchiveExtract('bad-zip-extract', [
        { id: '2', name: 'corrupt.zip', mime: 'application/zip', bytes: truncatedZip },
      ], {}),
    ).rejects.toThrow();
  });

  it('rejects empty 0-byte PDFs and disguised non-PDF files cleanly', async () => {
    const emptyBytes = new ArrayBuffer(0);
    const fakePdfBytes = strToBuf('<html><body>Not actually a PDF</body></html>');

    await expect(
      runPdfMerge(
        'empty-pdf',
        [{ id: '1', name: 'empty.pdf', mime: 'application/pdf', bytes: emptyBytes }],
        {},
      ),
    ).rejects.toThrow();

    await expect(
      runPdfExtractText(
        'fake-pdf',
        [{ id: '2', name: 'disguised.pdf', mime: 'application/pdf', bytes: fakePdfBytes }],
        { targetFormat: 'text' },
      ),
    ).rejects.toThrow();
  });

  it('handles UTF-8 BOM, stray whitespace, and ragged columns in CSV datasets', async () => {
    const messyCsv = '\uFEFF  id , name , notes \r\n1, Alice , line one\r\n2, Bob\r\n1, Alice , line one\r\n';
    const converted = await runSpreadsheetConvert(
      'messy-csv-convert',
      [{ id: '1', name: 'messy.csv', mime: 'text/csv', bytes: strToBuf(messyCsv) }],
      { targetFormat: 'json' },
    );
    expect(converted[0]?.filename).toBe('messy.json');
    const jsonRows = JSON.parse(new TextDecoder().decode(converted[0]!.bytes!));
    expect(jsonRows.length).toBe(3);

    const cleaned = await runDataCleanDedupe(
      'messy-csv-clean',
      [{ id: '1', name: 'messy.csv', mime: 'text/csv', bytes: strToBuf(messyCsv) }],
      { trimWhitespace: true, removeEmptyRows: true, deduplicate: true, targetFormat: 'csv' },
    );
    const cleanedText = new TextDecoder().decode(cleaned[0]!.bytes!);
    const lines = cleanedText.trim().split(/\r?\n/);
    expect(lines.length).toBe(3);
  });

  it('throws clear syntax errors on malformed JSON and YAML inputs', async () => {
    await expect(
      runDataFormatter(
        'bad-json',
        [{ id: '1', name: 'broken.json', mime: 'application/json', rawText: '{"a": [1, 2,' }],
        { targetFormat: 'json' },
      ),
    ).rejects.toThrow();

    await expect(
      runDataFormatter(
        'bad-yaml',
        [{ id: '2', name: 'broken.yaml', mime: 'text/yaml', rawText: 'foo:\n\t - : [unclosed' }],
        { targetFormat: 'json' },
      ),
    ).rejects.toThrow();
  });

  it('preserves extracted PDF line layout and math punctuation in pdf-layout DOCX mode', async () => {
    const samplePdfLayout = [
      '1. Let G be a graph with degree sequence (d1, d2, ..., dn). Prove that, for each k with 0 < k < n.',
      '2. Draw a connected graph whose degree sequence equals (5, 4, 3, 3, 3, 3, 3, 2, 2).',
      '8. * Let G be a graph of order n with n >= 4.',
    ].join('\n');

    const artifacts = await runMarkdownToDocx(
      'pdf-layout-docx',
      [{ id: '1', name: 'Marks_PCT.txt', mime: 'text/plain', bytes: strToBuf(samplePdfLayout) }],
      { sourceKind: 'pdf-layout', outputName: 'Marks_PCT.docx' },
    );
    expect(artifacts[0]?.filename).toBe('Marks_PCT.docx');
    const entries = unzipSync(new Uint8Array(artifacts[0]!.bytes!));
    const docXml = new TextDecoder().decode(entries['word/document.xml']!);

    expect(docXml).not.toContain('Heading1');
    expect(docXml).toContain('(d1, d2, ..., dn)');
    expect(docXml).toContain('8.');
    expect(docXml).toContain('<w:b');
    const paragraphCount = docXml.match(/<w:p[\s>]/g)?.length ?? 0;
    expect(paragraphCount).toBeGreaterThanOrEqual(3);
  });

  it('assigns explicit Core and Beta tiers across the built-in tool registry', () => {
    expect(resolveToolTier(defaultRegistry.getById('pdf-merge')!)).toBe('core');
    expect(resolveToolTier(defaultRegistry.getById('data-formatter')!)).toBe('core');
    expect(resolveToolTier(defaultRegistry.getById('har-network-inspector')!)).toBe('beta');
  });

  it('executes a saved JSON workflow recipe headlessly via the @purna/core CLI', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'purna-cli-test-'));
    try {
      const inputFile = path.join(tmpDir, 'payload.json');
      const recipeFile = path.join(tmpDir, 'recipe.json');
      const outDir = path.join(tmpDir, 'out');

      fs.writeFileSync(inputFile, '{"z":1,"a":2}', 'utf8');
      fs.writeFileSync(
        recipeFile,
        JSON.stringify({
          id: 'cli-smoke-recipe',
          name: 'Format then Sort',
          description: 'CLI recipe test',
          createdAt: '2026-11-30T00:00:00.000Z',
          updatedAt: '2026-11-30T00:00:00.000Z',
          steps: [
            {
              id: 'step-1',
              toolId: 'data-formatter',
              params: { targetFormat: 'yaml', mode: 'pretty', sortKeys: true },
            },
            {
              id: 'step-2',
              toolId: 'checksum-verifier',
              params: {},
            },
          ],
        }),
        'utf8',
      );

      const exitCode = await runCli(['run', recipeFile, inputFile, '--out', outDir]);
      expect(exitCode).toBe(0);
      const outFiles = fs.readdirSync(outDir);
      expect(outFiles).toContain('checksums.json');
      const report = fs.readFileSync(path.join(outDir, 'checksums.json'), 'utf8');
      expect(report).toContain('SHA-256');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
