import { unzipSync } from 'fflate';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { encodeRgbaPng } from '../tools/binary-helpers';
import { createArchivesEngineApi } from '../domains/archives';
import { createDevTextEngineApi } from '../domains/dev-text';
import { createDocsEngineApi } from '../domains/docs';
import { createEbooksEngineApi } from '../domains/ebooks';
import { createFontsEngineApi } from '../domains/fonts';
import { createImagesEngineApi } from '../domains/images';
import { createPdfEngineApi } from '../domains/pdf';
import { createSpreadsheetsEngineApi } from '../domains/spreadsheets';
import {
  ALL_BUILTIN_TOOL_CONFIGS,
  ConversionGraph,
  conversionPathToSteps,
  defaultConversionGraph,
  executeWorkflowSteps,
  formatMimeLabel,
  MemoryScratchAdapter,
  parseWorkflowRecipeJson,
  serializeWorkflowRecipe,
  WorkflowRecipeSchema,
  type LocalExecutorFn,
  type ToolDomain,
} from '../index';

const UTF8 = new TextEncoder();
const DECODER = new TextDecoder();

function toArrayBuffer(data: string | Uint8Array): ArrayBuffer {
  const bytes = typeof data === 'string' ? UTF8.encode(data) : data;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function createNodeLocalExecutor(): LocalExecutorFn {
  const scratch = new MemoryScratchAdapter();
  const docs = createDocsEngineApi(scratch);
  const pdf = createPdfEngineApi(scratch);
  const images = createImagesEngineApi(scratch);
  const spreadsheets = createSpreadsheetsEngineApi(scratch);
  const archives = createArchivesEngineApi(scratch);
  const ebooks = createEbooksEngineApi(scratch);
  const fonts = createFontsEngineApi(scratch);
  const devText = createDevTextEngineApi(scratch);

  const map: Partial<Record<ToolDomain, { runTool: typeof docs.runTool }>> = {
    docs,
    pdf,
    images,
    spreadsheets,
    archives,
    ebooks,
    fonts,
    'dev-text': devText,
  };

  return async (domain, req) => {
    const api = map[domain];
    if (!api) {
      throw new Error(`Node test runner does not emulate domain "${domain}"`);
    }
    return api.runTool(req);
  };
}

describe('Phase 5 Multi-Hop Graph Runner & Workflow Recipes', () => {
  it('verifies tool registry count and friendly MIME formatting helpers', () => {
    expect(ALL_BUILTIN_TOOL_CONFIGS.length).toBeGreaterThanOrEqual(90);
    expect(formatMimeLabel('application/vnd.apache.parquet')).toBe('Apache Parquet (.parquet)');
    expect(formatMimeLabel('application/x-custom-binary')).toBe('application/x-custom-binary');
  });

  it('routes JSON -> YAML -> XML across 2 real hops with attached default params', async () => {
    const path = defaultConversionGraph.findShortestPath('application/json', 'text/yaml', {
      executableOnly: true,
    });
    expect(path).not.toBeNull();
    expect(path!.hops[0]?.defaultParams?.targetFormat).toBe('yaml');

    const runLocal = createNodeLocalExecutor();
    const stepJsonToYaml = conversionPathToSteps(path!);
    const yamlToXmlPath = defaultConversionGraph.findShortestPath('text/yaml', 'application/xml', {
      executableOnly: true,
    });
    expect(yamlToXmlPath).not.toBeNull();

    const combinedSteps = [...stepJsonToYaml, ...conversionPathToSteps(yamlToXmlPath!)];
    expect(combinedSteps).toHaveLength(2);

    const progressEvents: number[] = [];
    const result = await executeWorkflowSteps({
      steps: combinedSteps,
      initialInputs: [
        {
          id: 'in-1',
          name: 'config.json',
          mime: 'application/json',
          bytes: toArrayBuffer('{"service":"purna","port":8000,"tags":["fast","local"]}'),
        },
      ],
      runLocal,
      onProgress: (u) => progressEvents.push(u.overallPercent),
    });

    expect(result.stepOutputs).toHaveLength(2);
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(DECODER.decode(result.stepOutputs[0]!.bytes!)).toContain('service: purna');
    const xmlOut = DECODER.decode(result.finalArtifact.bytes!);
    expect(xmlOut).toContain('<service>purna</service>');
    expect(result.finalArtifact.filename.endsWith('.xml')).toBe(true);
  });

  it('executes real CSV -> Parquet -> CSV multi-hop round-trip pipeline in Node', async () => {
    const toParquet = defaultConversionGraph.findShortestPath(
      'text/csv',
      'application/vnd.apache.parquet',
      { executableOnly: true },
    );
    const toCsv = defaultConversionGraph.findShortestPath(
      'application/vnd.apache.parquet',
      'text/csv',
      { executableOnly: true },
    );
    expect(toParquet).not.toBeNull();
    expect(toCsv).not.toBeNull();

    const result = await executeWorkflowSteps({
      steps: [...conversionPathToSteps(toParquet!), ...conversionPathToSteps(toCsv!)],
      initialInputs: [
        {
          id: 'csv-1',
          name: 'ledger.csv',
          mime: 'text/csv',
          bytes: toArrayBuffer('id,city,amount\n1,Hyderabad,420\n2,Pilani,950\n'),
        },
      ],
      runLocal: createNodeLocalExecutor(),
    });

    expect(result.stepOutputs).toHaveLength(2);
    expect(result.stepOutputs[0]!.mime).toBe('application/vnd.apache.parquet');
    const roundTripCsv = DECODER.decode(result.finalArtifact.bytes!);
    expect(roundTripCsv).toContain('Hyderabad');
    expect(roundTripCsv).toContain('Pilani');
  });

  it('executes EPUB -> Markdown -> HTML multi-hop e-book conversion end-to-end', async () => {
    const runLocal = createNodeLocalExecutor();

    const epubBuild = await runLocal('ebooks', {
      jobId: 'seed-epub',
      toolId: 'markdown-to-epub',
      inputs: [
        {
          id: 'md-in',
          name: 'book.md',
          mime: 'text/markdown',
          bytes: toArrayBuffer('# Chapter One\n\nPurna multi-hop book pipeline works cleanly.\n'),
        },
      ],
      params: { title: 'Phase 5 Handbook', author: 'Purna' },
    });
    const epubBytes = epubBuild.outputs[0]!.bytes!;

    const path = defaultConversionGraph.findShortestPath('application/epub+zip', 'text/html', {
      executableOnly: true,
    });
    expect(path).not.toBeNull();

    const result = await executeWorkflowSteps({
      steps: conversionPathToSteps(path!),
      initialInputs: [
        {
          id: 'epub-1',
          name: 'handbook.epub',
          mime: 'application/epub+zip',
          bytes: epubBytes,
        },
      ],
      runLocal,
    });

    expect(result.stepOutputs.length).toBeGreaterThanOrEqual(1);
    const htmlOut = DECODER.decode(result.finalArtifact.bytes!);
    expect(htmlOut.toLowerCase()).toContain('chapter one');
    expect(htmlOut.toLowerCase()).toContain('multi-hop book pipeline');
  });

  it('validates and round-trips WorkflowRecipe JSON recipes with Zod', () => {
    const now = '2026-11-30T00:00:00.000Z';
    const serialized = serializeWorkflowRecipe({
      id: 'wf-data-audit',
      name: 'JSON to YAML and Hash',
      description: 'Converts structured JSON config to YAML and computes SHA-256 digest.',
      createdAt: now,
      updatedAt: now,
      steps: [
        { id: 's1', toolId: 'data-formatter', label: 'Format as YAML', params: { targetFormat: 'yaml' } },
        { id: 's2', toolId: 'checksum-verifier', label: 'Compute Digest', params: { algorithm: 'SHA-256' } },
      ],
    });

    const parsed = parseWorkflowRecipeJson(serialized);
    expect(parsed.id).toBe('wf-data-audit');
    expect(parsed.steps).toHaveLength(2);

    const invalid = WorkflowRecipeSchema.safeParse({
      id: 'wf-empty',
      name: 'Empty',
      createdAt: now,
      updatedAt: now,
      steps: [],
    });
    expect(invalid.success).toBe(false);
  });

  it('handles cancellation AbortSignal, unknown tools, and missing cloud executors cleanly', async () => {
    const runLocal = createNodeLocalExecutor();
    const controller = new AbortController();
    controller.abort();

    await expect(
      executeWorkflowSteps({
        steps: [{ toolId: 'checksum-verifier' }],
        initialInputs: [{ id: 'f', name: 'a.txt', mime: 'text/plain', bytes: toArrayBuffer('hi') }],
        runLocal,
        signal: controller.signal,
      }),
    ).rejects.toThrow(/cancelled/i);

    await expect(
      executeWorkflowSteps({
        steps: [{ toolId: 'nonexistent-tool-xyz' }],
        initialInputs: [{ id: 'f', name: 'a.txt', mime: 'text/plain', bytes: toArrayBuffer('hi') }],
        runLocal,
      }),
    ).rejects.toThrow(/unknown tool/i);

    const customGraph = new ConversionGraph([
      {
        id: 'cloud-edge',
        fromMime: 'application/x-mobipocket-ebook',
        toMime: 'application/pdf',
        toolId: 'ebook-convert-calibre',
        engineTarget: 'cloud-queue',
        label: 'Cloud E-book',
        weight: 2,
      },
    ]);
    const cloudPath = customGraph.findShortestPath('application/x-mobipocket-ebook', 'application/pdf');
    expect(cloudPath).not.toBeNull();

    await expect(
      executeWorkflowSteps({
        steps: conversionPathToSteps(cloudPath!),
        initialInputs: [{ id: 'm', name: 'b.mobi', mime: 'application/x-mobipocket-ebook', bytes: toArrayBuffer('x') }],
        runLocal,
      }),
    ).rejects.toThrow(/cloud execution/i);
  });

  it('preserves PDF line/paragraph spacing and builds both structured and visual DOCX cleanly', async () => {
    const runLocal = createNodeLocalExecutor();

    // Build a PDF with two distinct numbered lines and tight math punctuation
    const pdfDoc = await PDFDocument.create();
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const page = pdfDoc.addPage([600, 800]);
    page.drawText('1. Let G be a graph with sequence (d1, d2, dn).', { x: 50, y: 720, size: 12, font });
    page.drawText('2. Draw a connected graph with order n.', { x: 50, y: 675, size: 12, font });
    const pdfBytes = await pdfDoc.save();

    const extracted = await runLocal('pdf', {
      jobId: 'pdf-layout-extract',
      toolId: 'pdf-extract-text',
      inputs: [{ id: 'p1', name: 'problems.pdf', mime: 'application/pdf', bytes: toArrayBuffer(pdfBytes) }],
      params: { targetFormat: 'markdown' },
    });
    const mdText = DECODER.decode(extracted.outputs[0]!.bytes!);
    expect(mdText).toContain('(d1, d2, dn)');
    expect(mdText).not.toContain('( d 1');
    expect(mdText).toContain('1. Let G be a graph');
    expect(mdText).toContain('\n\n2. Draw a connected graph');

    const docxOut = await runLocal('docs', {
      jobId: 'md-to-docx-layout',
      toolId: 'markdown-to-docx',
      inputs: [{ id: 'md', name: 'problems.md', mime: 'text/markdown', bytes: extracted.outputs[0]!.bytes }],
      params: { title: 'Problems' },
    });
    const docxZip = unzipSync(new Uint8Array(docxOut.outputs[0]!.bytes!));
    const docXml = DECODER.decode(docxZip['word/document.xml']!);
    expect(docXml).toContain('1. ');
    expect(docXml).toContain('2. ');

    // Verify visual-pages PNG embedding into DOCX
    const tinyPng = encodeRgbaPng(new Uint8Array([15, 118, 110, 255, 15, 118, 110, 255, 15, 118, 110, 255, 15, 118, 110, 255]), 2, 2);
    const visualDocx = await runLocal('docs', {
      jobId: 'visual-docx',
      toolId: 'markdown-to-docx',
      inputs: [{ id: 'png', name: 'page-1.png', mime: 'image/png', bytes: toArrayBuffer(tinyPng) }],
      params: { title: 'Visual Problems', embedImagesMode: 'visual-pages' },
    });
    const visualZip = unzipSync(new Uint8Array(visualDocx.outputs[0]!.bytes!));
    expect(Object.keys(visualZip).some((k) => k.startsWith('word/media/'))).toBe(true);
    expect(DECODER.decode(visualZip['word/document.xml']!)).toContain('w:drawing');
  });
});
