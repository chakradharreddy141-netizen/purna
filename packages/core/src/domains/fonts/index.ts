import opentype from 'opentype.js';
import { escapeXml } from '../../tools/binary-helpers';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';

const UTF8_ENCODER = new TextEncoder();

function parseFontBytes(bytes: Uint8Array, mime: string, name: string): opentype.Font {
  if (
    mime === 'font/woff2' ||
    name.toLowerCase().endsWith('.woff2') ||
    (bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32)
  ) {
    throw new Error(
      'WOFF2 Brotli fonts require native decompression (available in Phase 4 Cloud FontTools). Upload TTF, OTF, or WOFF.',
    );
  }
  return opentype.parse(toArrayBuffer(bytes));
}

export const runFontInspectorGlyphs: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Font Inspector requires a .ttf, .otf, or .woff font file.');

  onProgress?.({ jobId, stage: 'reading', percent: 35, message: 'Parsing OpenType tables' });
  const bytes = getInputBytes(input);
  const font = parseFontBytes(bytes, input.mime, input.name);
  const mode = rawParams.outputFormat === 'specimen-svg' ? 'specimen-svg' : 'json';

  if (mode === 'specimen-svg') {
    const sample1 = 'The quick brown fox jumps over 0123456789';
    const sample2 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz';
    const p1 = font.getPath(sample1, 28, 72, 26);
    const p2 = font.getPath(sample2, 28, 126, 20);
    const title = font.names.fullName?.en || font.names.fontFamily?.en || input.name;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 860 170" width="860" height="170"><rect width="860" height="170" fill="#111318"/><text x="28" y="28" fill="#8b949e" font-family="monospace" font-size="12">${escapeXml(title)} · ${font.numGlyphs} glyphs · UPM ${font.unitsPerEm}</text><path d="${p1.toPathData(2)}" fill="#f0f4f8"/><path d="${p2.toPathData(2)}" fill="#14b8a6"/></svg>\n`;
    const encoded = UTF8_ENCODER.encode(svg);
    return [
      {
        id: `${jobId}-specimen`,
        filename: replaceExtension(input.name, 'svg'),
        mime: 'image/svg+xml',
        bytes: toArrayBuffer(encoded),
        previewKind: 'image',
        previewData: {
          engineUsed: 'opentype.js',
          items: [
            {
              filename: replaceExtension(input.name, 'svg'),
              mime: 'image/svg+xml',
              width: 860,
              height: 170,
              originalByteSize: bytes.byteLength,
              outputByteSize: encoded.byteLength,
            },
          ],
        },
      },
    ];
  }

  const info = {
    filename: input.name,
    byteSize: bytes.byteLength,
    outlinesFormat: font.outlinesFormat,
    numGlyphs: font.numGlyphs,
    unitsPerEm: font.unitsPerEm,
    ascender: font.ascender,
    descender: font.descender,
    tables: Object.keys(font.tables).sort(),
    names: {
      fontFamily: font.names.fontFamily,
      fontSubfamily: font.names.fontSubfamily,
      fullName: font.names.fullName,
      version: font.names.version,
      designer: font.names.designer,
      license: font.names.license,
    },
  };
  const json = `${JSON.stringify(info, null, 2)}\n`;
  const encoded = UTF8_ENCODER.encode(json);
  return [
    {
      id: `${jobId}-font-info`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-metrics.json`,
      mime: 'application/json',
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: json,
        sourceFormat: 'font',
        targetFormat: 'json',
        mode: 'font-inspect',
        lineCount: json.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

export const runFontTextToSvg: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Font Text-to-SVG requires a .ttf, .otf, or .woff font file.');
  onProgress?.({ jobId, stage: 'processing', percent: 55, message: 'Outlining glyph vector paths' });

  const bytes = getInputBytes(input);
  const font = parseFontBytes(bytes, input.mime, input.name);
  const text = (typeof rawParams.text === 'string' && rawParams.text) || 'Purna';
  const fontSize = Math.max(12, Math.min(240, Number(rawParams.fontSize ?? 72) || 72));
  const fillColor = (typeof rawParams.fillColor === 'string' && rawParams.fillColor.trim()) || '#0f766e';

  const glyphPath = font.getPath(text, 24, fontSize + 16, fontSize);
  const box = glyphPath.getBoundingBox();
  const width = Math.max(64, Math.ceil(Math.max(box.x2 + 24, font.getAdvanceWidth(text, fontSize) + 48)));
  const height = Math.max(48, Math.ceil(Math.max(box.y2 + 24, fontSize * 1.5)));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><path d="${glyphPath.toPathData(2)}" fill="${escapeXml(fillColor)}"/></svg>\n`;
  const encoded = UTF8_ENCODER.encode(svg);

  return [
    {
      id: `${jobId}-text-svg`,
      filename: `${input.name.replace(/\.[^.]+$/, '')}-outlined.svg`,
      mime: 'image/svg+xml',
      bytes: toArrayBuffer(encoded),
      previewKind: 'image',
      previewData: {
        engineUsed: 'opentype.js path vectorizer',
        items: [
          {
            filename: `${input.name.replace(/\.[^.]+$/, '')}-outlined.svg`,
            mime: 'image/svg+xml',
            width,
            height,
            originalByteSize: bytes.byteLength,
            outputByteSize: encoded.byteLength,
          },
        ],
      },
    },
  ];
};

export const FONTS_HANDLERS: Record<string, LocalToolHandler> = {
  'font-inspector-glyphs': runFontInspectorGlyphs,
  'font-text-to-svg': runFontTextToSvg,
};

export function createFontsEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(FONTS_HANDLERS, scratch);
}
