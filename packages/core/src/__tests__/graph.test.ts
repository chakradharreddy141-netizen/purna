import { describe, expect, it } from 'vitest';
import { ConversionGraph, defaultConversionGraph } from '../graph/router';

describe('ConversionGraph multi-hop routing', () => {
  it('resolves EPUB -> Markdown -> DOCX locally now, and routes MOBI -> DOCX via cloud Calibre', () => {
    const localPath = defaultConversionGraph.findShortestPath(
      'application/epub+zip',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      { executableOnly: true },
    );

    expect(localPath).not.toBeNull();
    expect(localPath!.hops.map((h) => h.toMime)).toEqual([
      'text/markdown',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
    expect(localPath!.requiresCloud).toBe(false);

    const cloudPath = defaultConversionGraph.findShortestPath(
      'application/x-mobipocket-ebook',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    expect(cloudPath).not.toBeNull();
    expect(cloudPath!.hops.map((h) => h.toMime)).toEqual([
      'text/html',
      'text/markdown',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]);
    expect(cloudPath!.cloudHopCount).toBe(1);
    expect(cloudPath!.requiresCloud).toBe(true);
  });

  it('resolves MKV -> WAV -> SRT multi-hop subtitle pipeline', () => {
    const path = defaultConversionGraph.findShortestPath('video/x-matroska', 'application/x-subrip');

    expect(path).not.toBeNull();
    expect(path!.hops.map((h) => h.toolId)).toEqual(['video-extract-audio', 'whisper-transcribe']);
  });

  it('respects executableOnly and allowCloud filters across Phases 1-4 vs Phase 5 Whisper', () => {
    const blockedLocalOnly = defaultConversionGraph.findShortestPath(
      'application/x-mobipocket-ebook',
      'text/html',
      { executableOnly: true, allowCloud: false },
    );
    const blockedPhase5Whisper = defaultConversionGraph.findShortestPath(
      'audio/wav',
      'application/x-subrip',
      { executableOnly: true },
    );
    const activeJson = defaultConversionGraph.findShortestPath('application/json', 'text/yaml', {
      executableOnly: true,
    });
    const activeXlsxParquet = defaultConversionGraph.findShortestPath(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.apache.parquet',
      { executableOnly: true },
    );

    expect(blockedLocalOnly).toBeNull();
    expect(blockedPhase5Whisper).toBeNull();
    expect(activeJson).not.toBeNull();
    expect(activeJson!.requiresCloud).toBe(false);
    expect(activeXlsxParquet).not.toBeNull();
    expect(activeXlsxParquet!.hops.map((h) => h.toMime)).toEqual([
      'text/csv',
      'application/vnd.apache.parquet',
    ]);
  });

  it('prefers local wasm-worker routes over cloud-queue routes when weighted cost is equal', () => {
    const graph = new ConversionGraph([
      {
        id: 'cloud-direct',
        fromMime: 'image/png',
        toMime: 'application/pdf',
        toolId: 'cloud-pdf',
        engineTarget: 'cloud-queue',
        label: 'Cloud PNG -> PDF',
        weight: 2,
      },
      {
        id: 'local-step-1',
        fromMime: 'image/png',
        toMime: 'image/webp',
        toolId: 'local-webp',
        engineTarget: 'wasm-worker',
        label: 'Local PNG -> WebP',
        weight: 1,
      },
      {
        id: 'local-step-2',
        fromMime: 'image/webp',
        toMime: 'application/pdf',
        toolId: 'local-pdf',
        engineTarget: 'wasm-worker',
        label: 'Local WebP -> PDF',
        weight: 1,
      },
    ]);

    const resolved = graph.findShortestPath('image/png', 'application/pdf');
    expect(resolved).not.toBeNull();
    expect(resolved!.totalWeight).toBe(2);
    expect(resolved!.requiresCloud).toBe(false);
    expect(resolved!.hops.map((h) => h.id)).toEqual(['local-step-1', 'local-step-2']);
  });

  it('returns null for unreachable target formats', () => {
    expect(defaultConversionGraph.findShortestPath('application/json', 'video/mp4')).toBeNull();
  });
});
