import exifr from 'exifr';
import { zipSync } from 'fflate';
import { optimize } from 'svgo/browser';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { ImageCompareEntry } from '../../worker/protocol';

type VipsInstance = Awaited<ReturnType<typeof import('wasm-vips')>>;
let vipsPromise: Promise<VipsInstance | null> | null = null;

export async function tryGetVips(): Promise<VipsInstance | null> {
  const isNode = typeof process !== 'undefined' && Boolean(process.versions?.node);
  const hasThreads =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof globalThis.crossOriginIsolated === 'boolean' ? globalThis.crossOriginIsolated : true);

  if (!isNode && !hasThreads) {
    return null;
  }

  if (!vipsPromise) {
    vipsPromise = (async () => {
      try {
        const mod = await import('wasm-vips');
        const VipsFactory =
          (mod as unknown as { default?: typeof import('wasm-vips') }).default ??
          (mod as unknown as typeof import('wasm-vips'));
        const vips = await VipsFactory({
          dynamicLibraries: ['vips-heif.wasm'],
          ...(isNode
            ? {}
            : {
                locateFile: (file: string) => `/wasm/vips/${file}`,
                mainScriptUrlOrBlob: '/wasm/vips/vips-es6.js',
              }),
        });
        return vips;
      } catch {
        return null;
      }
    })();
  }
  return vipsPromise;
}

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

function resolveTargetImageFormat(formatParam: unknown, fallbackMime: string): { mime: string; ext: string } {
  switch (formatParam) {
    case 'jpeg':
    case 'jpg':
      return { mime: 'image/jpeg', ext: 'jpg' };
    case 'png':
      return { mime: 'image/png', ext: 'png' };
    case 'webp':
      return { mime: 'image/webp', ext: 'webp' };
    case 'avif':
      return { mime: 'image/avif', ext: 'avif' };
    default: {
      const ext = MIME_TO_EXT[fallbackMime] ?? 'png';
      return { mime: MIME_TO_EXT[fallbackMime] ? fallbackMime : 'image/png', ext };
    }
  }
}

interface RasterTransformOptions {
  targetMime: string;
  quality: number;
  maxWidth?: number;
  maxHeight?: number;
  lockAspectRatio?: boolean;
  stripMetadata?: boolean;
}

interface RasterResult {
  bytes: Uint8Array;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  engineUsed: string;
}

async function transformWithVips(
  vips: VipsInstance,
  inputBytes: Uint8Array,
  opts: RasterTransformOptions,
): Promise<RasterResult> {
  const src = vips.Image.newFromBuffer(inputBytes);
  const originalWidth = src.width;
  const originalHeight = src.height;
  let working = src;

  try {
    if (opts.maxWidth || opts.maxHeight) {
      const targetW = opts.maxWidth ?? originalWidth;
      const targetH = opts.maxHeight ?? originalHeight;
      if (opts.lockAspectRatio !== false) {
        const scale = Math.min(targetW / originalWidth, targetH / originalHeight, 1);
        if (scale < 1) {
          working = src.resize(scale);
        }
      } else {
        const sx = Math.min(1, targetW / originalWidth);
        const sy = Math.min(1, targetH / originalHeight);
        if (sx < 1 || sy < 1) {
          working = src.resize(sx, { vscale: sy });
        }
      }
    }

    const outWidth = working.width;
    const outHeight = working.height;
    const q = Math.max(10, Math.min(100, Math.round(opts.quality)));

    const keep = opts.stripMetadata ? ('none' as const) : ('all' as const);
    let outBytes: Uint8Array;
    if (opts.targetMime === 'image/jpeg') {
      outBytes = working.jpegsaveBuffer({ Q: q, keep });
    } else if (opts.targetMime === 'image/webp') {
      outBytes = working.webpsaveBuffer({ Q: q, keep });
    } else if (opts.targetMime === 'image/avif') {
      outBytes = working.heifsaveBuffer({ Q: q, compression: 'av1', keep });
    } else {
      outBytes = working.pngsaveBuffer({ keep });
    }

    return {
      bytes: new Uint8Array(outBytes),
      width: outWidth,
      height: outHeight,
      originalWidth,
      originalHeight,
      engineUsed: 'wasm-vips',
    };
  } finally {
    if (working !== src) working.delete();
    src.delete();
  }
}

async function transformWithOffscreenCanvas(
  inputBytes: Uint8Array,
  sourceMime: string,
  opts: RasterTransformOptions,
): Promise<RasterResult> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('Neither wasm-vips nor OffscreenCanvas is available in this runtime.');
  }

  const bitmap = await createImageBitmap(new Blob([toArrayBuffer(inputBytes)], { type: sourceMime }));
  let outWidth = 0;
  let outHeight = 0;
  let originalWidth = 0;
  let originalHeight = 0;
  let canvas: OffscreenCanvas;
  try {
    originalWidth = bitmap.width;
    originalHeight = bitmap.height;

    outWidth = originalWidth;
    outHeight = originalHeight;
    if (opts.maxWidth || opts.maxHeight) {
      const targetW = opts.maxWidth ?? originalWidth;
      const targetH = opts.maxHeight ?? originalHeight;
      if (opts.lockAspectRatio !== false) {
        const scale = Math.min(targetW / originalWidth, targetH / originalHeight, 1);
        outWidth = Math.max(1, Math.round(originalWidth * scale));
        outHeight = Math.max(1, Math.round(originalHeight * scale));
      } else {
        outWidth = Math.max(1, Math.min(originalWidth, targetW));
        outHeight = Math.max(1, Math.min(originalHeight, targetH));
      }
    }

    canvas = new OffscreenCanvas(outWidth, outHeight);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not obtain 2D OffscreenCanvas context.');
    }
    ctx.drawImage(bitmap, 0, 0, outWidth, outHeight);
  } finally {
    bitmap.close();
  }

  const blob = await canvas.convertToBlob({
    type: opts.targetMime,
    quality: Math.max(0.1, Math.min(1, opts.quality / 100)),
  });
  if (opts.targetMime === 'image/avif' && blob.type !== 'image/avif') {
    throw new Error('AVIF encoding requires cross-origin isolated WebAssembly (libheif) or native browser AVIF support.');
  }

  return {
    bytes: new Uint8Array(await blob.arrayBuffer()),
    width: outWidth,
    height: outHeight,
    originalWidth,
    originalHeight,
    engineUsed: 'OffscreenCanvas',
  };
}

async function transformImage(
  inputBytes: Uint8Array,
  sourceMime: string,
  opts: RasterTransformOptions,
): Promise<RasterResult> {
  const vips = await tryGetVips();
  if (vips) {
    try {
      return await transformWithVips(vips, inputBytes, opts);
    } catch {
      // Fall back to OffscreenCanvas if codec support in vips module is unavailable
    }
  }
  return transformWithOffscreenCanvas(inputBytes, sourceMime, opts);
}

export const runImageConvert: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length === 0) throw new Error('Image Converter requires at least one image.');

  const quality = typeof rawParams.quality === 'number' ? rawParams.quality : 82;
  const stripMetadata = rawParams.stripMetadata !== false;
  const target = resolveTargetImageFormat(rawParams.targetFormat, inputs[0]!.mime);

  const items: ImageCompareEntry[] = [];
  const encodedBuffers: Array<{ name: string; bytes: Uint8Array }> = [];
  let engineUsed = 'OffscreenCanvas';

  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.round(((i + 0.5) / inputs.length) * 80) + 10,
      message: `Converting ${input.name}`,
    });
    const inBytes = getInputBytes(input);
    const result = await transformImage(inBytes, input.mime, {
      targetMime: target.mime,
      quality,
      stripMetadata,
    });
    engineUsed = result.engineUsed;
    const outName = replaceExtension(input.name, target.ext);
    encodedBuffers.push({ name: outName, bytes: result.bytes });
    items.push({
      filename: outName,
      mime: target.mime,
      width: result.width,
      height: result.height,
      originalWidth: result.originalWidth,
      originalHeight: result.originalHeight,
      originalByteSize: inBytes.byteLength,
      outputByteSize: result.bytes.byteLength,
      originalBytes: inputs.length === 1 ? toArrayBuffer(inBytes) : undefined,
      originalMime: input.mime,
    });
  }

  if (encodedBuffers.length === 1) {
    const first = encodedBuffers[0]!;
    return [
      {
        id: `${jobId}-img-0`,
        filename: first.name,
        mime: target.mime,
        bytes: toArrayBuffer(first.bytes),
        previewKind: 'image',
        previewData: { engineUsed, items },
      },
    ];
  }

  const zipMap: Record<string, Uint8Array> = {};
  for (const item of encodedBuffers) {
    zipMap[item.name] = item.bytes;
  }
  const zipped = zipSync(zipMap);

  return [
    {
      id: `${jobId}-img-zip`,
      filename: `converted-images-${target.ext}.zip`,
      mime: 'application/zip',
      bytes: toArrayBuffer(zipped),
      previewKind: 'image',
      previewData: { engineUsed, items },
    },
  ];
};

export const runImageResize: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Image Resize requires one image.');

  onProgress?.({ jobId, stage: 'processing', percent: 40, message: `Resizing ${input.name}` });
  const inBytes = getInputBytes(input);
  const preset = typeof rawParams.preset === 'string' ? rawParams.preset : '1600';
  const quality = typeof rawParams.quality === 'number' ? rawParams.quality : 80;
  const lockAspectRatio = rawParams.lockAspectRatio !== false;
  const target = resolveTargetImageFormat(rawParams.targetFormat, input.mime);

  let maxWidth: number | undefined;
  let maxHeight: number | undefined;
  if (preset === 'custom') {
    const cw = Number(rawParams.customWidth);
    const ch = Number(rawParams.customHeight);
    if (Number.isFinite(cw) && cw > 0) maxWidth = Math.round(cw);
    if (Number.isFinite(ch) && ch > 0) maxHeight = Math.round(ch);
  } else if (preset !== 'original') {
    const dim = Number(preset);
    if (Number.isFinite(dim) && dim > 0) {
      maxWidth = dim;
      maxHeight = dim;
    }
  }

  const result = await transformImage(inBytes, input.mime, {
    targetMime: target.mime,
    quality,
    maxWidth,
    maxHeight,
    lockAspectRatio,
    stripMetadata: true,
  });

  const outName = replaceExtension(input.name, target.ext);
  return [
    {
      id: `${jobId}-resized`,
      filename: outName,
      mime: target.mime,
      bytes: toArrayBuffer(result.bytes),
      previewKind: 'image',
      previewData: {
        engineUsed: result.engineUsed,
        items: [
          {
            filename: outName,
            mime: target.mime,
            width: result.width,
            height: result.height,
            originalWidth: result.originalWidth,
            originalHeight: result.originalHeight,
            originalByteSize: inBytes.byteLength,
            outputByteSize: result.bytes.byteLength,
            originalBytes: toArrayBuffer(inBytes),
            originalMime: input.mime,
          },
        ],
      },
    },
  ];
};

export const runSvgOptimize: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('SVG Optimizer requires an SVG file or pasted SVG markup.');

  onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Optimizing SVG paths' });
  const svgText = getInputText(input);
  const floatPrecision =
    typeof rawParams.floatPrecision === 'number' ? Math.round(rawParams.floatPrecision) : 2;
  const removeComments = rawParams.removeComments !== false;
  const removeViewBox = Boolean(rawParams.removeViewBox);
  const pretty = Boolean(rawParams.pretty);

  const result = optimize(svgText, {
    multipass: true,
    floatPrecision,
    js2svg: { pretty, indent: 2 },
    plugins: [
      {
        name: 'preset-default',
        params: {
          overrides: {
            removeComments: removeComments ? undefined : false,
            removeMetadata: removeComments ? undefined : false,
          },
        },
      },
      ...(removeViewBox ? (['removeViewBox'] as const) : []),
    ],
  });

  const encoded = new TextEncoder().encode(result.data);
  return [
    {
      id: `${jobId}-svg`,
      filename: replaceExtension(input.name, 'svg'),
      mime: 'image/svg+xml',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: result.data,
        sourceFormat: 'svg',
        targetFormat: 'svg',
        mode: pretty ? 'pretty' : 'optimized',
        lineCount: result.data.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

function sanitizeExifRecord(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object') return {};
  const clean: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (v instanceof Date) {
      clean[k] = v.toISOString();
    } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      clean[k] = v;
    }
  }
  return clean;
}

export const runExifInspector: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('EXIF Inspector requires an image file.');

  onProgress?.({ jobId, stage: 'reading', percent: 30, message: 'Parsing EXIF & GPS tags' });
  const inBytes = getInputBytes(input);
  let parsedExif: unknown = null;
  try {
    parsedExif = await exifr.parse(inBytes, { gps: true, exif: true });
  } catch {
    parsedExif = null;
  }

  const exifTags = sanitizeExifRecord(parsedExif);
  const stripExif = rawParams.stripExif !== false;
  const quality = typeof rawParams.quality === 'number' ? rawParams.quality : 92;

  let outputBytes = inBytes;
  let width = 0;
  let height = 0;
  let engineUsed = 'exifr';

  if (stripExif) {
    onProgress?.({ jobId, stage: 'processing', percent: 70, message: 'Stripping EXIF metadata' });
    const clean = await transformImage(inBytes, input.mime, {
      targetMime: input.mime,
      quality,
      stripMetadata: true,
    });
    outputBytes = clean.bytes;
    width = clean.width;
    height = clean.height;
    engineUsed = `exifr + ${clean.engineUsed}`;
  }

  const outName = stripExif
    ? `${input.name.replace(/\.[^.]+$/, '')}-clean.${MIME_TO_EXT[input.mime] ?? 'jpg'}`
    : input.name;

  return [
    {
      id: `${jobId}-exif`,
      filename: outName,
      mime: input.mime,
      bytes: toArrayBuffer(outputBytes),
      previewKind: 'image',
      previewData: {
        engineUsed,
        items: [
          {
            filename: outName,
            mime: input.mime,
            width,
            height,
            originalByteSize: inBytes.byteLength,
            outputByteSize: outputBytes.byteLength,
            originalBytes: toArrayBuffer(inBytes),
            originalMime: input.mime,
            exifTags,
            exifStripped: stripExif,
          },
        ],
      },
    },
  ];
};

import {
  runFaviconAppiconPack,
  runImageColorPalette,
  runImageCropPad,
  runImageFiltersAdjust,
  runImageSpriteCollage,
  runImageWatermarkFrame,
  runQrBarcodeStudio,
} from './images-studio';

export const IMAGES_HANDLERS: Record<string, LocalToolHandler> = {
  'image-convert': runImageConvert,
  'image-resize': runImageResize,
  'svg-optimize': runSvgOptimize,
  'exif-inspector': runExifInspector,
  'image-filters-adjust': runImageFiltersAdjust,
  'image-crop-pad': runImageCropPad,
  'image-watermark-frame': runImageWatermarkFrame,
  'favicon-appicon-pack': runFaviconAppiconPack,
  'image-sprite-collage': runImageSpriteCollage,
  'image-color-palette': runImageColorPalette,
  'qr-barcode-studio': runQrBarcodeStudio,
};

export function createImagesEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(IMAGES_HANDLERS, scratch);
}
