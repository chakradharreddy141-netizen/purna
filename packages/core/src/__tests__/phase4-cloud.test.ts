import { describe, expect, it } from 'vitest';
import {
  ALL_BUILTIN_TOOL_CONFIGS,
  CLOUD_TOOL_QUEUES,
  ConversionGraph,
  defaultConversionGraph,
  detectFileType,
} from '..';

describe('Phase 4 Cloud Multi-Engine Pools, Signatures & Hybrid Graph', () => {
  it('registers all 90+ tools and routes every cloud-queue and media hybrid tool cleanly', () => {
    expect(ALL_BUILTIN_TOOL_CONFIGS.length).toBeGreaterThanOrEqual(90);

    const cloudTools = ALL_BUILTIN_TOOL_CONFIGS.filter((t) => t.engineTarget === 'cloud-queue');
    expect(cloudTools.map((t) => t.id)).toEqual(
      expect.arrayContaining([
        'office-to-pdf-pro',
        'pdf-to-office-pro',
        'pdf-security-pro',
        'ebook-convert-calibre',
        'archive-pro-7z',
        'tabular-polars-pro',
        'pro-image-raw-psd',
      ]),
    );

    for (const cfg of cloudTools) {
      expect(['docs_books_archives', 'media_transcode']).toContain(CLOUD_TOOL_QUEUES[cfg.id]);
    }

    const mediaHybrids = ALL_BUILTIN_TOOL_CONFIGS.filter(
      (t) => t.engineTarget === 'hybrid' && (t.domain === 'audio' || t.domain === 'video'),
    );
    for (const cfg of mediaHybrids) {
      if (cfg.id !== 'subtitle-convert-clean') {
        expect(CLOUD_TOOL_QUEUES[cfg.id], `Hybrid media tool ${cfg.id} missing cloud fallback queue`).toBe(
          'media_transcode',
        );
      }
    }
  });

  it('detects PSD, TIFF, PostScript EPS, and MOBI magic signatures accurately', () => {
    expect(detectFileType(new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x01])).mime).toBe(
      'image/vnd.adobe.photoshop',
    );
    expect(detectFileType(new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00])).mime).toBe('image/tiff');
    expect(detectFileType(new TextEncoder().encode('%!PS-Adobe-3.0 EPSF-3.0\n')).mime).toBe(
      'application/postscript',
    );
    const mobi = new Uint8Array(72);
    mobi.set(new TextEncoder().encode('BOOKMOBI'), 60);
    expect(detectFileType(mobi, 'novel.mobi').mime).toBe('application/x-mobipocket-ebook');
  });

  it('resolves Phase 4 cloud routes while keeping local wasm-worker edges higher priority', () => {
    const mobiToEpub = defaultConversionGraph.findShortestPath(
      'application/x-mobipocket-ebook',
      'application/epub+zip',
      { executableOnly: true },
    );
    expect(mobiToEpub?.requiresCloud).toBe(true);
    expect(mobiToEpub?.hops.map((h) => h.toolId)).toEqual(['ebook-convert-calibre']);

    const rarToZip = defaultConversionGraph.findShortestPath('application/vnd.rar', 'application/zip', {
      executableOnly: true,
    });
    expect(rarToZip?.hops.map((h) => h.toolId)).toEqual(['archive-pro-7z']);

    // Verify DOCX -> PDF prefers local reflow engine (weight 1) unless explicitly invoked on LibreOffice Pro (weight 6)
    const docxToPdf = defaultConversionGraph.findShortestPath(
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/pdf',
      { executableOnly: true },
    );
    expect(docxToPdf).not.toBeNull();
    expect(docxToPdf!.requiresCloud).toBe(false);
    expect(docxToPdf!.hops[0]?.toolId).toBe('docx-to-pdf');

    const localGraph = new ConversionGraph(defaultConversionGraph.listEdges());
    expect(
      localGraph.findShortestPath('image/heic', 'image/png', { executableOnly: true, allowCloud: false }),
    ).toBeNull();
    expect(
      localGraph.findShortestPath('image/heic', 'image/png', { executableOnly: true, allowCloud: true })?.hops[0]
        ?.toolId,
    ).toBe('pro-image-raw-psd');
  });
});
