import jsQR from 'jsqr';
import QRCode from 'qrcode';
import {
  buildZipOutputArtifact,
  encodeMultiIco,
  encodeRgbaPng,
  escapeXml,
} from '../../tools/binary-helpers';
import {
  getInputBytes,
  getInputText,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import { tryGetVips } from './index';

const UTF8_ENCODER = new TextEncoder();

async function decodeToCanvasPixels(
  bytes: Uint8Array,
  mime: string,
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    const bitmap = await createImageBitmap(new Blob([toArrayBuffer(bytes)], { type: mime }));
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not acquire 2D canvas context.');
      ctx.drawImage(bitmap, 0, 0);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return { width: canvas.width, height: canvas.height, rgba: imgData.data };
    } finally {
      bitmap.close();
    }
  }

  const vips = await tryGetVips();
  if (!vips) throw new Error('Image pixel decoder requires OffscreenCanvas or wasm-vips.');
  const im = vips.Image.newFromBuffer(bytes);
  try {
    const rgbaIm = im.bands === 4 ? im : im.bandjoin(255);
    const mem = new Uint8ClampedArray(rgbaIm.writeToMemory());
    if (rgbaIm !== im) rgbaIm.delete();
    return { width: im.width, height: im.height, rgba: mem };
  } finally {
    im.delete();
  }
}

async function resizeImageToPng(bytes: Uint8Array, mime: string, size: number): Promise<Uint8Array> {
  if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    const bitmap = await createImageBitmap(new Blob([toArrayBuffer(bytes)], { type: mime }));
    try {
      const canvas = new OffscreenCanvas(size, size);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not acquire 2D context.');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bitmap, 0, 0, size, size);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  }

  const vips = await tryGetVips();
  if (!vips) throw new Error('Favicon generator requires OffscreenCanvas or wasm-vips.');
  const im = vips.Image.newFromBuffer(bytes);
  let scaled: typeof im | null = null;
  try {
    const sx = size / Math.max(1, im.width);
    const sy = size / Math.max(1, im.height);
    scaled = im.resize(sx, { vscale: sy });
    return new Uint8Array(scaled.writeToBuffer('.png'));
  } finally {
    scaled?.delete();
    im.delete();
  }
}

export const runImageFiltersAdjust: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Image Filters & Transform requires an image.');
  const inBytes = getInputBytes(input);
  const rotateDeg = Number(rawParams.rotateDeg ?? 0) || 0;
  const flipH = Boolean(rawParams.flipHorizontal);
  const flipV = Boolean(rawParams.flipVertical);
  const grayscale = Boolean(rawParams.grayscale);
  const invert = Boolean(rawParams.invert);
  const sepia = Boolean(rawParams.sepia);
  const brightness = Math.max(20, Math.min(200, Number(rawParams.brightness ?? 100) || 100));
  const contrast = Math.max(20, Math.min(200, Number(rawParams.contrast ?? 100) || 100));
  const saturation = Math.max(0, Math.min(200, Number(rawParams.saturation ?? 100) || 100));

  onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Applying color and geometry transforms' });

  let outBytes: Uint8Array;
  let outMime: 'image/jpeg' | 'image/png' = 'image/png';
  let outW = 0;
  let outH = 0;
  let origW = 0;
  let origH = 0;
  let engine = 'OffscreenCanvas';

  if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    const bitmap = await createImageBitmap(new Blob([toArrayBuffer(inBytes)], { type: input.mime }));
    try {
      origW = bitmap.width;
      origH = bitmap.height;
      const swap = Math.abs(rotateDeg) % 180 === 90;
      outW = swap ? origH : origW;
      outH = swap ? origW : origH;
      const canvas = new OffscreenCanvas(outW, outH);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not acquire 2D context.');

      const filters: string[] = [];
      if (brightness !== 100) filters.push(`brightness(${brightness}%)`);
      if (contrast !== 100) filters.push(`contrast(${contrast}%)`);
      if (saturation !== 100) filters.push(`saturate(${saturation}%)`);
      if (grayscale) filters.push('grayscale(100%)');
      if (sepia) filters.push('sepia(100%)');
      if (invert) filters.push('invert(100%)');
      if (filters.length > 0 && 'filter' in ctx) ctx.filter = filters.join(' ');

      ctx.translate(outW / 2, outH / 2);
      ctx.rotate((rotateDeg * Math.PI) / 180);
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
      ctx.drawImage(bitmap, -origW / 2, -origH / 2);
      outMime = input.mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const blob = await canvas.convertToBlob({ type: outMime, quality: 0.9 });
      outBytes = new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
    }
  } else {
    const vips = await tryGetVips();
    if (!vips) throw new Error('Image Filters requires OffscreenCanvas or wasm-vips.');
    engine = 'wasm-vips';
    let cur = vips.Image.newFromBuffer(inBytes);
    origW = cur.width;
    origH = cur.height;
    const swap = (t: typeof cur) => {
      cur.delete();
      cur = t;
    };
    if (rotateDeg % 360 !== 0) {
      const normalized = ((rotateDeg % 360) + 360) % 360;
      if (normalized === 90) swap(cur.rot(vips.Angle.d90));
      else if (normalized === 180) swap(cur.rot(vips.Angle.d180));
      else if (normalized === 270) swap(cur.rot(vips.Angle.d270));
    }
    if (flipH) swap(cur.flipHor());
    if (flipV) swap(cur.flipVer());
    if (grayscale) swap(cur.colourspace('b-w'));
    if (invert) swap(cur.invert());
    if (brightness !== 100) swap(cur.linear(brightness / 100, 0));
    outW = cur.width;
    outH = cur.height;
    outMime = 'image/png';
    outBytes = new Uint8Array(cur.writeToBuffer('.png'));
    cur.delete();
  }

  const outExt = outMime === 'image/jpeg' ? 'jpg' : 'png';
  const outFilename = `${input.name.replace(/\.[^.]+$/, '')}-adjusted.${outExt}`;

  return [
    {
      id: `${jobId}-filtered`,
      filename: outFilename,
      mime: outMime,
      bytes: toArrayBuffer(outBytes),
      previewKind: 'image',
      previewData: {
        engineUsed: engine,
        items: [
          {
            filename: outFilename,
            mime: outMime,
            width: outW,
            height: outH,
            originalWidth: origW,
            originalHeight: origH,
            originalByteSize: inBytes.byteLength,
            outputByteSize: outBytes.byteLength,
            originalBytes: toArrayBuffer(inBytes),
            originalMime: input.mime,
          },
        ],
      },
    },
  ];
};

const ASPECT_RATIOS: Record<string, [number, number]> = {
  '1:1': [1, 1],
  '16:9': [16, 9],
  '4:3': [4, 3],
  '9:16': [9, 16],
  '4:5': [4, 5],
};

export const runImageCropPad: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Image Crop & Pad requires an image.');
  const inBytes = getInputBytes(input);
  const mode = rawParams.mode === 'pad' ? 'pad' : 'crop';
  const ratioSpec = typeof rawParams.aspectRatio === 'string' ? rawParams.aspectRatio : '1:1';
  const bgColor = (typeof rawParams.padColor === 'string' && rawParams.padColor.trim()) || '#090a0c';

  onProgress?.({ jobId, stage: 'processing', percent: 55, message: `Applying ${ratioSpec} ${mode}` });

  const [rw, rh] = ASPECT_RATIOS[ratioSpec] ?? [1, 1];
  let outW = 0;
  let outH = 0;
  let origW = 0;
  let origH = 0;
  let outBytes: Uint8Array;
  let engine = 'OffscreenCanvas';

  if (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    const bitmap = await createImageBitmap(new Blob([toArrayBuffer(inBytes)], { type: input.mime }));
    try {
      origW = bitmap.width;
      origH = bitmap.height;

      const targetRatio = rw / rh;
      if (mode === 'pad') {
        if (origW / origH > targetRatio) {
          outW = origW;
          outH = Math.round(origW / targetRatio);
        } else {
          outH = origH;
          outW = Math.round(origH * targetRatio);
        }
        const canvas = new OffscreenCanvas(outW, outH);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not acquire 2D context.');
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(bitmap, (outW - origW) / 2, (outH - origH) / 2);
        outBytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
      } else {
        if (origW / origH > targetRatio) {
          outH = origH;
          outW = Math.max(1, Math.round(origH * targetRatio));
        } else {
          outW = origW;
          outH = Math.max(1, Math.round(origW / targetRatio));
        }
        const sx = Math.round((origW - outW) / 2);
        const sy = Math.round((origH - outH) / 2);
        const canvas = new OffscreenCanvas(outW, outH);
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Could not acquire 2D context.');
        ctx.drawImage(bitmap, sx, sy, outW, outH, 0, 0, outW, outH);
        outBytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
      }
    } finally {
      bitmap.close();
    }
  } else {
    const vips = await tryGetVips();
    if (!vips) throw new Error('Image Crop & Pad requires OffscreenCanvas or wasm-vips.');
    engine = 'wasm-vips';
    const im = vips.Image.newFromBuffer(inBytes);
    try {
      origW = im.width;
      origH = im.height;
      const targetRatio = rw / rh;
      if (mode === 'pad') {
        if (origW / origH > targetRatio) {
          outW = origW;
          outH = Math.round(origW / targetRatio);
        } else {
          outH = origH;
          outW = Math.round(origH * targetRatio);
        }
        const hex = bgColor.replace('#', '');
        const r = Number.parseInt(hex.slice(0, 2), 16);
        const g = Number.parseInt(hex.slice(2, 4), 16);
        const b = Number.parseInt(hex.slice(4, 6), 16);
        const rgb = [Number.isFinite(r) ? r : 9, Number.isFinite(g) ? g : 10, Number.isFinite(b) ? b : 12];
        const background = im.bands >= 4 ? [...rgb, 255] : im.bands === 1 ? [rgb[0]!] : rgb;
        const padded = im.embed(Math.floor((outW - origW) / 2), Math.floor((outH - origH) / 2), outW, outH, {
          extend: vips.Extend.background,
          background,
        });
        try {
          outBytes = new Uint8Array(padded.writeToBuffer('.png'));
        } finally {
          padded.delete();
        }
      } else {
        if (origW / origH > targetRatio) {
          outH = origH;
          outW = Math.max(1, Math.round(origH * targetRatio));
        } else {
          outW = origW;
          outH = Math.max(1, Math.round(origW / targetRatio));
        }
        const cropped = im.crop(Math.floor((origW - outW) / 2), Math.floor((origH - outH) / 2), outW, outH);
        try {
          outBytes = new Uint8Array(cropped.writeToBuffer('.png'));
        } finally {
          cropped.delete();
        }
      }
    } finally {
      im.delete();
    }
  }

  return [
    {
      id: `${jobId}-cropped`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-${mode}.png`,
      mime: 'image/png',
      bytes: toArrayBuffer(outBytes),
      previewKind: 'image',
      previewData: {
        engineUsed: engine,
        items: [
          {
            filename: `${input.name.replace(/\.[^.]+$/, '')}-${mode}.png`,
            mime: 'image/png',
            width: outW,
            height: outH,
            originalWidth: origW,
            originalHeight: origH,
            originalByteSize: inBytes.byteLength,
            outputByteSize: outBytes.byteLength,
            originalBytes: toArrayBuffer(inBytes),
            originalMime: input.mime,
          },
        ],
      },
    },
  ];
};

export const runImageWatermarkFrame: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Image Watermark & Frame requires an image.');
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error('Image Watermark & Frame requires browser OffscreenCanvas.');
  }

  const inBytes = getInputBytes(input);
  const watermarkText = typeof rawParams.watermarkText === 'string' ? rawParams.watermarkText.trim() : '';
  const borderPx = Math.max(0, Math.min(200, Number(rawParams.borderPx ?? 0) || 0));
  const borderColor = (typeof rawParams.borderColor === 'string' && rawParams.borderColor.trim()) || '#ffffff';
  const opacity = Math.max(0.1, Math.min(1, (Number(rawParams.opacity ?? 55) || 55) / 100));

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Drawing watermark and frame' });
  const bitmap = await createImageBitmap(new Blob([toArrayBuffer(inBytes)], { type: input.mime }));
  const origW = bitmap.width;
  const origH = bitmap.height;
  const outW = origW + borderPx * 2;
  const outH = origH + borderPx * 2;

  const canvas = new OffscreenCanvas(outW, outH);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not acquire 2D context.');
  }
  try {
    if (borderPx > 0) {
      ctx.fillStyle = borderColor;
      ctx.fillRect(0, 0, outW, outH);
    }
    ctx.drawImage(bitmap, borderPx, borderPx);
  } finally {
    bitmap.close();
  }

  if (watermarkText) {
    const fontSize = Math.max(14, Math.round(Math.min(origW, origH) * 0.05));
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.font = `600 ${fontSize}px sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 3;
    const textW = ctx.measureText(watermarkText).width;
    const x = Math.max(borderPx + 12, outW - borderPx - textW - 18);
    const y = outH - borderPx - 18;
    ctx.strokeText(watermarkText, x, y);
    ctx.fillText(watermarkText, x, y);
    ctx.restore();
  }

  const outBytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  return [
    {
      id: `${jobId}-framed`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-watermarked.png`,
      mime: 'image/png',
      bytes: toArrayBuffer(outBytes),
      previewKind: 'image',
      previewData: {
        engineUsed: 'OffscreenCanvas',
        items: [
          {
            filename: `${input.name.replace(/\.[^.]+$/, '')}-watermarked.png`,
            mime: 'image/png',
            width: outW,
            height: outH,
            originalWidth: origW,
            originalHeight: origH,
            originalByteSize: inBytes.byteLength,
            outputByteSize: outBytes.byteLength,
            originalBytes: toArrayBuffer(inBytes),
            originalMime: input.mime,
          },
        ],
      },
    },
  ];
};

export const runFaviconAppiconPack: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Favicon & App Icon Pack requires one square PNG, JPG, WebP, or SVG.');
  const inBytes = getInputBytes(input);
  const appName = (typeof rawParams.appName === 'string' && rawParams.appName.trim()) || 'Purna App';

  const sizes = [16, 32, 48, 180, 192, 512];
  const zipMap: Record<string, Uint8Array> = {};
  const icoEntries: Array<{ width: number; height: number; png: Uint8Array }> = [];

  for (let i = 0; i < sizes.length; i += 1) {
    const size = sizes[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.round(((i + 0.5) / sizes.length) * 75) + 10,
      message: `Generating ${size}x${size} PNG`,
    });
    const png = await resizeImageToPng(inBytes, input.mime, size);
    zipMap[`icons/icon-${size}x${size}.png`] = png;
    if (size === 180) zipMap['apple-touch-icon.png'] = png;
    if (size <= 48) icoEntries.push({ width: size, height: size, png });
  }

  zipMap['favicon.ico'] = encodeMultiIco(icoEntries);
  zipMap['site.webmanifest'] = UTF8_ENCODER.encode(
    `${JSON.stringify(
      {
        name: appName,
        short_name: appName,
        icons: [
          { src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512x512.png', sizes: '512x512', type: 'image/png' },
        ],
        display: 'standalone',
      },
      null,
      2,
    )}\n`,
  );

  return [buildZipOutputArtifact(`${jobId}-favicons`, `${input.name.replace(/\.[^.]+$/, '')}-favicons.zip`, zipMap)];
};

export const runImageSpriteCollage: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) throw new Error('Sprite & Grid Collage requires at least 2 images.');
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
    throw new Error('Sprite & Grid Collage requires browser OffscreenCanvas.');
  }

  const cols = Math.max(1, Math.min(8, Number(rawParams.columns ?? 3) || 3));
  const gap = Math.max(0, Math.min(48, Number(rawParams.gapPx ?? 8) || 8));
  const tileSize = Math.max(48, Math.min(512, Number(rawParams.tileSizePx ?? 192) || 192));
  const generateCss = rawParams.mode === 'css-sprite';

  onProgress?.({ jobId, stage: 'processing', percent: 50, message: `Compositing ${inputs.length} images` });
  const rows = Math.ceil(inputs.length / cols);
  const width = cols * tileSize + (cols + 1) * gap;
  const height = rows * tileSize + (rows + 1) * gap;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not acquire 2D context.');
  if (!generateCss) {
    ctx.fillStyle = '#090a0c';
    ctx.fillRect(0, 0, width, height);
  }

  const cssRules: string[] = [`.sprite { background-image: url('sprite.png'); background-repeat: no-repeat; display: inline-block; width: ${tileSize}px; height: ${tileSize}px; }`];
  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i]!;
    const bitmap = await createImageBitmap(new Blob([toArrayBuffer(getInputBytes(item))], { type: item.mime }));
    try {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = gap + col * (tileSize + gap);
      const y = gap + row * (tileSize + gap);
      ctx.drawImage(bitmap, x, y, tileSize, tileSize);
      const cls = item.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || `item-${i}`;
      cssRules.push(`.sprite-${cls} { background-position: -${x}px -${y}px; }`);
    } finally {
      bitmap.close();
    }
  }

  const pngBytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  if (generateCss) {
    return [
      buildZipOutputArtifact(`${jobId}-sprite-zip`, 'sprite-bundle.zip', {
        'sprite.png': pngBytes,
        'sprite.css': UTF8_ENCODER.encode(`${cssRules.join('\n')}\n`),
      }),
    ];
  }

  return [
    {
      id: `${jobId}-collage`,
      filename: 'collage.png',
      mime: 'image/png',
      bytes: toArrayBuffer(pngBytes),
      previewKind: 'image',
      previewData: {
        engineUsed: 'OffscreenCanvas grid composer',
        items: [
          {
            filename: 'collage.png',
            mime: 'image/png',
            width,
            height,
            originalByteSize: inputs.reduce((s, x) => s + getInputBytes(x).byteLength, 0),
            outputByteSize: pngBytes.byteLength,
          },
        ],
      },
    },
  ];
};

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

export const runImageColorPalette: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Color Palette Extractor requires an image.');
  onProgress?.({ jobId, stage: 'processing', percent: 45, message: 'Sampling image pixel histogram' });

  const { width, height, rgba } = await decodeToCanvasPixels(getInputBytes(input), input.mime);
  const count = Math.max(3, Math.min(12, Number(rawParams.colorCount ?? 6) || 6));
  const step = Math.max(1, Math.floor((width * height) / 4000));
  const buckets = new Map<string, { r: number; g: number; b: number; hits: number }>();

  for (let px = 0; px < width * height; px += step) {
    const i = px * 4;
    if ((rgba[i + 3] ?? 255) < 64) continue;
    const qr = Math.round((rgba[i] ?? 0) / 24) * 24;
    const qg = Math.round((rgba[i + 1] ?? 0) / 24) * 24;
    const qb = Math.round((rgba[i + 2] ?? 0) / 24) * 24;
    const key = `${qr},${qg},${qb}`;
    const bucket = buckets.get(key) ?? { r: 0, g: 0, b: 0, hits: 0 };
    bucket.r += rgba[i] ?? 0;
    bucket.g += rgba[i + 1] ?? 0;
    bucket.b += rgba[i + 2] ?? 0;
    bucket.hits += 1;
    buckets.set(key, bucket);
  }

  const palette = Array.from(buckets.values())
    .sort((a, b) => b.hits - a.hits)
    .slice(0, count)
    .map((b, idx) => {
      const r = Math.round(b.r / b.hits);
      const g = Math.round(b.g / b.hits);
      const bl = Math.round(b.b / b.hits);
      const hex = rgbToHex(r, g, bl);
      return { token: `--palette-${idx + 1}`, hex, rgb: `rgb(${r}, ${g}, ${bl})`, samples: b.hits };
    });

  const format = rawParams.outputFormat === 'css' ? 'css' : 'json';
  const text =
    format === 'css'
      ? `:root {\n${palette.map((c) => `  ${c.token}: ${c.hex};`).join('\n')}\n}\n`
      : `${JSON.stringify({ filename: input.name, dimensions: { width, height }, palette }, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(text);

  return [
    {
      id: `${jobId}-palette`,
      filename: replaceExtension(input.name, format),
      mime: format === 'css' ? 'text/css' : 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text,
        sourceFormat: 'image',
        targetFormat: format,
        mode: 'color-palette',
        lineCount: text.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runQrBarcodeStudio: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('QR & Barcode Studio requires text/URL input or an image containing a QR code.');

  const isImageInput = input.mime.startsWith('image/') && input.mime !== 'image/svg+xml' && rawParams.mode !== 'generate';
  if (rawParams.mode === 'scan' || isImageInput) {
    onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Decoding QR payload from image' });
    const { width, height, rgba } = await decodeToCanvasPixels(getInputBytes(input), input.mime);
    const decoded = jsQR(rgba, width, height, { inversionAttempts: 'attemptBoth' });
    if (!decoded) {
      throw new Error('No QR code detected inside uploaded image.');
    }
    const json = `${JSON.stringify({ filename: input.name, version: decoded.version, payload: decoded.data }, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(json);
    return [
      {
        id: `${jobId}-qr-decoded`,
        filename: replaceExtension(input.name, 'json'),
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: json,
          sourceFormat: input.mime,
          targetFormat: 'json',
          mode: 'qr-decode',
          lineCount: json.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'processing', percent: 50, message: 'Encoding QR code matrix' });
  const text = getInputText(input).trim() || 'https://purna.local';
  const ecl =
    rawParams.errorCorrection === 'L' || rawParams.errorCorrection === 'Q' || rawParams.errorCorrection === 'H'
      ? rawParams.errorCorrection
      : 'M';
  const darkHex = (typeof rawParams.darkColor === 'string' && rawParams.darkColor.trim()) || '#090a0c';
  const lightHex = (typeof rawParams.lightColor === 'string' && rawParams.lightColor.trim()) || '#ffffff';
  const outFmt = rawParams.outputFormat === 'png' ? 'png' : 'svg';

  if (outFmt === 'png') {
    const qr = QRCode.create(text, { errorCorrectionLevel: ecl });
    const count = qr.modules.size;
    const scale = 10;
    const quiet = 4;
    const size = (count + quiet * 2) * scale;
    const rgba = new Uint8Array(size * size * 4);

    const parseHex = (h: string): [number, number, number] => {
      const clean = h.replace('#', '');
      return clean.length === 6
        ? [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16)]
        : [9, 10, 12];
    };
    const [dr, dg, db] = parseHex(darkHex);
    const [lr, lg, lb] = parseHex(lightHex);

    for (let y = 0; y < size; y += 1) {
      const modY = Math.floor(y / scale) - quiet;
      for (let x = 0; x < size; x += 1) {
        const modX = Math.floor(x / scale) - quiet;
        const dark = modX >= 0 && modX < count && modY >= 0 && modY < count && qr.modules.get(modY, modX);
        const idx = (y * size + x) * 4;
        rgba[idx] = dark ? dr : lr;
        rgba[idx + 1] = dark ? dg : lg;
        rgba[idx + 2] = dark ? db : lb;
        rgba[idx + 3] = 255;
      }
    }
    const pngBytes = encodeRgbaPng(rgba, size, size);
    return [
      {
        id: `${jobId}-qr-png`,
        filename: 'qr-code.png',
        mime: 'image/png',
        bytes: toArrayBuffer(pngBytes),
        previewKind: 'image',
        previewData: {
          engineUsed: 'qrcode pure matrix + PNG encoder',
          items: [
            {
              filename: 'qr-code.png',
              mime: 'image/png',
              width: size,
              height: size,
              originalByteSize: UTF8_ENCODER.encode(text).byteLength,
              outputByteSize: pngBytes.byteLength,
            },
          ],
        },
      },
    ];
  }

  const svg = await QRCode.toString(text, {
    type: 'svg',
    errorCorrectionLevel: ecl,
    margin: 2,
    color: { dark: escapeXml(darkHex), light: escapeXml(lightHex) },
  });
  const encoded = UTF8_ENCODER.encode(svg);
  return [
    {
      id: `${jobId}-qr-svg`,
      filename: 'qr-code.svg',
      mime: 'image/svg+xml',
      bytes: toArrayBuffer(encoded),
      previewKind: 'image',
      previewData: {
        engineUsed: 'qrcode SVG matrix',
        items: [
          {
            filename: 'qr-code.svg',
            mime: 'image/svg+xml',
            width: 320,
            height: 320,
            originalByteSize: UTF8_ENCODER.encode(text).byteLength,
            outputByteSize: encoded.byteLength,
          },
        ],
      },
    },
  ];
};
