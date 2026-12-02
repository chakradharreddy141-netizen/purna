import { describe, expect, it } from 'vitest';
import { detectFileType } from '../detection/detect';
import { AI_HANDLERS, formatOcrResults } from '../domains/ai';
import { ARCHIVES_HANDLERS } from '../domains/archives';
import { DEV_TEXT_HANDLERS } from '../domains/dev-text';
import { DOCS_HANDLERS } from '../domains/docs';
import { EBOOKS_HANDLERS } from '../domains/ebooks';
import { FONTS_HANDLERS } from '../domains/fonts';
import { IMAGES_HANDLERS } from '../domains/images';
import {
  AUDIO_HANDLERS,
  createMediaEngineApi,
  encodeWavPcm,
  getWavDurationSec,
  parseWavPcm,
  VIDEO_HANDLERS,
} from '../domains/media';
import { PDF_HANDLERS, WorkerOffscreenCanvasFactory } from '../domains/pdf';
import { SPREADSHEETS_HANDLERS } from '../domains/spreadsheets';
import { defaultConversionGraph } from '../graph/router';
import { ALL_BUILTIN_TOOL_CONFIGS, CLOUD_TOOL_QUEUES, createBuiltinRegistry } from '..';
import { evaluateLocalGuardrail } from '../storage/guardrails';
import { MemoryScratchAdapter } from '../storage/opfs';
import { toArrayBuffer } from '../tools/runner';

const UTF8 = new TextEncoder();
const DECODER = new TextDecoder();

function makeSineWav(durationSec = 2, freqHz = 440, sampleRate = 16000): Uint8Array {
  const frameCount = Math.round(durationSec * sampleRate);
  const left = new Float32Array(frameCount);
  const right = new Float32Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    const val = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 0.6;
    left[i] = val;
    right[i] = val * 0.8;
  }
  return encodeWavPcm({
    sampleRate,
    channels: 2,
    bitsPerSample: 16,
    samples: [left, right],
  });
}

describe('Phase 3 Client Media, Subtitles, OCR & Guardrails', () => {
  it('enforces 100% registry-to-handler parity across all 11 domains including audio, video, and ai', () => {
    const registry = createBuiltinRegistry();
    expect(ALL_BUILTIN_TOOL_CONFIGS.length).toBe(registry.listAll().length);
    expect(ALL_BUILTIN_TOOL_CONFIGS.length).toBeGreaterThanOrEqual(83);

    const domainMaps: Record<string, Record<string, unknown>> = {
      docs: DOCS_HANDLERS,
      pdf: PDF_HANDLERS,
      images: IMAGES_HANDLERS,
      spreadsheets: SPREADSHEETS_HANDLERS,
      archives: ARCHIVES_HANDLERS,
      ebooks: EBOOKS_HANDLERS,
      fonts: FONTS_HANDLERS,
      'dev-text': DEV_TEXT_HANDLERS,
      audio: AUDIO_HANDLERS,
      video: VIDEO_HANDLERS,
      ai: AI_HANDLERS,
    };

    for (const cfg of ALL_BUILTIN_TOOL_CONFIGS) {
      if (cfg.engineTarget === 'cloud-queue') {
        expect(CLOUD_TOOL_QUEUES[cfg.id], `Missing cloud queue for ${cfg.id}`).toBeDefined();
      } else {
        expect(
          domainMaps[cfg.domain]?.[cfg.id],
          `Missing worker handler for ${cfg.domain}/${cfg.id}`,
        ).toBeTypeOf('function');
      }
    }
  });

  it('detects media, ADTS AAC, SRT, WebVTT, LRC, and ASS files accurately', () => {
    const aacAdts = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x02, 0x1f, 0xfc]);
    expect(detectFileType(aacAdts, 'clip.aac').mime).toBe('audio/aac');

    const srt = '1\n00:00:01,000 --> 00:00:03,000\n<b>Hello world</b>\n';
    expect(detectFileType(UTF8.encode(srt), 'captions.srt').mime).toBe('application/x-subrip');

    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nLine one\n';
    expect(detectFileType(UTF8.encode(vtt), 'captions.vtt').mime).toBe('text/vtt');

    const lrc = '[00:12.50]First verse line\n[00:16.00]Second line\n';
    expect(detectFileType(UTF8.encode(lrc), 'song.lrc').mime).toBe('text/lrc');

    const ass = '[Script Info]\nScriptType: v4.00+\n\n[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Line\n';
    expect(detectFileType(UTF8.encode(ass), 'styled.ass').mime).toBe('text/x-ssa');
  });

  it('evaluates mobile 50MB and desktop 200MB RAM guardrails with override logic', () => {
    const mediaToolCfg = {
      engineTarget: 'hybrid' as const,
      cloudFallbackThresholdMB: { mobile: 50, desktop: 200 },
    };

    const desktopOk = evaluateLocalGuardrail(mediaToolCfg, 120 * 1024 * 1024, false, {
      isMobile: false,
      deviceMemoryGB: 8,
      hardwareConcurrency: 8,
      crossOriginIsolated: true,
    });
    expect(desktopOk.exceedsRecommendedLimit).toBe(false);
    expect(desktopOk.recommendedMode).toBe('local');

    const desktopOver = evaluateLocalGuardrail(mediaToolCfg, 240 * 1024 * 1024, false, {
      isMobile: false,
      deviceMemoryGB: 8,
      hardwareConcurrency: 8,
      crossOriginIsolated: true,
    });
    expect(desktopOver.exceedsRecommendedLimit).toBe(true);
    expect(desktopOver.canOverrideLocally).toBe(true);
    expect(desktopOver.recommendedMode).toBe('override-available');

    const desktopForced = evaluateLocalGuardrail(mediaToolCfg, 240 * 1024 * 1024, true, {
      isMobile: false,
      deviceMemoryGB: 8,
      hardwareConcurrency: 8,
      crossOriginIsolated: true,
    });
    expect(desktopForced.recommendedMode).toBe('local');

    const mobileBlocked = evaluateLocalGuardrail(mediaToolCfg, 65 * 1024 * 1024, true, {
      isMobile: true,
      deviceMemoryGB: 4,
      hardwareConcurrency: 4,
      crossOriginIsolated: false,
    });
    expect(mobileBlocked.exceedsRecommendedLimit).toBe(true);
    expect(mobileBlocked.canOverrideLocally).toBe(false);
    expect(mobileBlocked.recommendedMode).toBe('cloud-recommended');
  });

  it('runs pure-TS WAV trim with fades, crossfade merge, and speed/gain normalization', async () => {
    const api = createMediaEngineApi(new MemoryScratchAdapter());
    const wavBytes = makeSineWav(2.0, 440, 16000);
    const wavAb = toArrayBuffer(wavBytes);

    const trimmedRes = await api.runTool({
      jobId: 'wav-trim-1',
      toolId: 'audio-trim',
      inputs: [{ id: 'a1', name: 'tone.wav', mime: 'audio/wav', bytes: wavAb }],
      params: { startSec: 0.25, endSec: 1.25, fadeInSec: 0.1, fadeOutSec: 0.1, outputFormat: 'wav' },
    });

    const trimmedArtifact = trimmedRes.outputs[0]!;
    expect(trimmedArtifact.previewKind).toBe('media');
    const parsedTrimmed = parseWavPcm(new Uint8Array(trimmedArtifact.bytes!));
    expect(getWavDurationSec(parsedTrimmed)).toBeCloseTo(1.0, 1);
    expect(Math.abs(parsedTrimmed.samples[0]![0]!)).toBeLessThan(0.01);

    const track2 = makeSineWav(1.0, 660, 16000);
    const track2Ab = toArrayBuffer(track2);
    const mergedRes = await api.runTool({
      jobId: 'wav-merge-1',
      toolId: 'audio-merge',
      inputs: [
        { id: 't1', name: 'tone1.wav', mime: 'audio/wav', bytes: trimmedArtifact.bytes! },
        { id: 't2', name: 'tone2.wav', mime: 'audio/wav', bytes: track2Ab },
      ],
      params: { crossfadeSec: 0.25, normalizeMix: true, outputFormat: 'wav' },
    });

    const parsedMerged = parseWavPcm(new Uint8Array(mergedRes.outputs[0]!.bytes!));
    expect(getWavDurationSec(parsedMerged)).toBeCloseTo(1.75, 1);

    const speedRes = await api.runTool({
      jobId: 'wav-fx-1',
      toolId: 'audio-normalize-effects',
      inputs: [{ id: 's1', name: 'tone.wav', mime: 'audio/wav', bytes: wavAb }],
      params: { targetLufs: '-16', gainDb: -3, tempo: 2, outputFormat: 'wav' },
    });
    const parsedFast = parseWavPcm(new Uint8Array(speedRes.outputs[0]!.bytes!));
    expect(getWavDurationSec(parsedFast)).toBeCloseTo(1.0, 1);
  });

  it('converts SRT -> VTT/LRC/ASS, strips formatting tags, shifts timestamps, and clamps overlaps', async () => {
    const api = createMediaEngineApi(new MemoryScratchAdapter());
    const noisySrt = [
      '1',
      '00:00:01,000 --> 00:00:04,000',
      '<b>Hello</b> <i>World</i>!',
      '',
      '2',
      '00:00:03,000 --> 00:00:05,000',
      '{\\an8}Overlapping cue',
      '',
    ].join('\n');

    const vttRes = await api.runTool({
      jobId: 'sub-1',
      toolId: 'subtitle-convert-clean',
      inputs: [{ id: 'sub', name: 'demo.srt', mime: 'application/x-subrip', rawText: noisySrt }],
      params: { targetFormat: 'vtt', shiftMs: 500, stripHtmlTags: true, fixOverlaps: true },
    });

    const vttText = DECODER.decode(vttRes.outputs[0]!.bytes!);
    expect(vttRes.outputs[0]!.mime).toBe('text/vtt');
    expect(vttText.startsWith('WEBVTT')).toBe(true);
    expect(vttText).toContain('00:00:01.500 --> 00:00:03.490');
    expect(vttText).toContain('00:00:03.500 --> 00:00:05.500');
    expect(vttText).toContain('Hello World!');
    expect(vttText).toContain('Overlapping cue');
    expect(vttText).not.toContain('<b>');
    expect(vttText).not.toContain('{\\an8}');

    const lrcRes = await api.runTool({
      jobId: 'sub-2',
      toolId: 'subtitle-convert-clean',
      inputs: [{ id: 'sub', name: 'demo.vtt', mime: 'text/vtt', rawText: vttText }],
      params: { targetFormat: 'lrc', shiftMs: 0, stripHtmlTags: true, fixOverlaps: true },
    });
    expect(DECODER.decode(lrcRes.outputs[0]!.bytes!)).toContain('[00:01.50]Hello World!');
  });

  it('formats OCR outputs into TXT, Markdown, and word-box JSON cleanly', () => {
    const pages = [
      {
        sourceName: 'invoice.png',
        pageNumber: 1,
        confidence: 94.2,
        text: 'PURNA WORKBENCH 2026',
        words: [{ text: 'PURNA', confidence: 96, bbox: { x0: 10, y0: 10, x1: 80, y1: 30 } }],
      },
    ];
    expect(formatOcrResults(pages, 'txt', 'eng').mime).toBe('text/plain');
    expect(formatOcrResults(pages, 'md', 'eng').text).toContain('## invoice.png');
    const jsonOut = formatOcrResults(pages, 'json', 'eng');
    expect(jsonOut.mime).toBe('application/json');
    expect(JSON.parse(jsonOut.text).pages[0].words[0].text).toBe('PURNA');
  });

  it('promotes Phase 3 media, subtitle, and OCR conversion edges in ConversionGraph', () => {
    const mp4ToMp3 = defaultConversionGraph.findShortestPath('video/mp4', 'audio/mpeg', {
      executableOnly: true,
    });
    expect(mp4ToMp3?.hops.map((h) => h.toolId)).toEqual(['video-extract-audio']);

    const webmToGif = defaultConversionGraph.findShortestPath('video/webm', 'image/gif', {
      executableOnly: true,
    });
    expect(webmToGif?.hops.map((h) => h.toolId)).toEqual(['video-to-gif']);

    const pngToTxt = defaultConversionGraph.findShortestPath('image/png', 'text/plain', {
      executableOnly: true,
    });
    expect(pngToTxt?.hops.map((h) => h.toolId)).toEqual(['ocr-extract']);

    const srtToVtt = defaultConversionGraph.findShortestPath('application/x-subrip', 'text/vtt', {
      executableOnly: true,
    });
    expect(srtToVtt?.hops.map((h) => h.toolId)).toEqual(['subtitle-convert-clean']);
  });

  it('provides pdf.js v6 OffscreenCanvasFactory methods including getNoAlphaContext for PDF OCR and rendering', () => {
    const contextCalls: Array<{ type: string; options?: Record<string, unknown> }> = [];
    const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;

    class MockOffscreenCanvas {
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
      }
      getContext(type: string, options?: Record<string, unknown>) {
        contextCalls.push({ type, options });
        return { canvas: this };
      }
    }

    (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas = MockOffscreenCanvas;
    try {
      const factory = new WorkerOffscreenCanvasFactory();
      const created = factory.create(120, 80);
      expect(created.canvas.width).toBe(120);
      expect(created.canvas.height).toBe(80);
      expect(typeof factory.getNoAlphaContext).toBe('function');
      expect(typeof factory._createCanvas).toBe('function');

      const noAlphaCtx = factory.getNoAlphaContext(created.canvas);
      expect(noAlphaCtx).toBeTruthy();
      expect(contextCalls).toContainEqual({
        type: '2d',
        options: { alpha: false, willReadFrequently: true },
      });

      factory.reset(created, 240, 160);
      expect(created.canvas.width).toBe(240);
      expect(created.canvas.height).toBe(160);

      factory.destroy(created);
      expect(created.canvas).toBeNull();
      expect(created.context).toBeNull();
    } finally {
      (globalThis as unknown as { OffscreenCanvas: unknown }).OffscreenCanvas =
        OriginalOffscreenCanvas;
    }
  });
});
