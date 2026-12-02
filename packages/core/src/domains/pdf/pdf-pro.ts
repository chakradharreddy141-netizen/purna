import { structuredPatch } from 'diff';
import { unzlibSync } from 'fflate';
import {
  PDFCheckBox,
  PDFDocument,
  PDFDropdown,
  PDFName,
  PDFNumber,
  PDFRadioGroup,
  PDFRawStream,
  PDFTextField,
  StandardFonts,
  rgb,
} from 'pdf-lib';
import {
  buildZipOutputArtifact,
  encodeRgbaPng,
  toWinAnsiSafe,
} from '../../tools/binary-helpers';
import { getInputBytes, replaceExtension, toArrayBuffer, type LocalToolHandler } from '../../tools/runner';
import type { DiffHunkData, DiffLineEntry } from '../../worker/protocol';
import { parsePageRanges, WorkerOffscreenCanvasFactory } from './index';

const UTF8_ENCODER = new TextEncoder();
const MAX_IMAGE_XOBJECT_PIXELS = 64_000_000;

function numParam(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

async function loadPdfDocument(bytes: Uint8Array, label = 'PDF'): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/encrypt|password/i.test(msg)) {
      throw new Error(
        `${label} is encrypted or password-protected. Unlock it with PDF Security Pro before processing.`,
      );
    }
    throw err;
  }
}

async function openPdfJs(pdfBytes: Uint8Array, password?: string) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (typeof window === 'undefined' && typeof self !== 'undefined') {
    pdfjs.GlobalWorkerOptions.workerSrc = '/wasm/pdf/pdf.worker.min.mjs';
  }
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    password,
    disableFontFace: true,
    isOffscreenCanvasSupported: typeof OffscreenCanvas !== 'undefined',
    CanvasFactory: WorkerOffscreenCanvasFactory,
  });
  try {
    const doc = await loadingTask.promise;
    return { loadingTask, doc, OPS: pdfjs.OPS };
  } catch (err) {
    await loadingTask.destroy().catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    if (/password/i.test(msg)) {
      throw new Error(
        'This PDF is encrypted or password-protected. Unlock it with PDF Security Pro before processing.',
      );
    }
    throw err;
  }
}

interface PdfSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL: boolean;
}

function cleanPdfStr(raw: string): string {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, '');
}

function shouldInsertSpaceBetween(prevText: string, nextText: string, gap: number, fontHeight: number): boolean {
  if (!prevText || !nextText) return false;
  if (/\s$/.test(prevText) || /^\s/.test(nextText)) return false;
  const lastChar = prevText[prevText.length - 1]!;
  const firstChar = nextText[0]!;
  if ('([{\u2018\u201C'.includes(lastChar) && gap < fontHeight * 0.55) return false;
  if (')]}\u2019\u201D.,;:!?'.includes(firstChar) && gap < fontHeight * 0.45) return false;
  return gap >= Math.max(1.1, fontHeight * 0.16);
}

async function extractPageTexts(pdfBytes: Uint8Array): Promise<string[]> {
  const { loadingTask, doc } = await openPdfJs(pdfBytes);
  try {
    const pages: string[] = [];
    for (let p = 1; p <= doc.numPages; p += 1) {
      const page = await doc.getPage(p);
      try {
        const content = await page.getTextContent();
        const spans: PdfSpan[] = [];
        for (const rawItem of content.items) {
          if (!('str' in rawItem)) continue;
          const cleaned = cleanPdfStr(rawItem.str);
          if (!cleaned && !rawItem.hasEOL) continue;
          const tr = Array.isArray(rawItem.transform) ? rawItem.transform : [1, 0, 0, 12, 0, 0];
          const tr2 = numParam(tr[2], 0);
          const tr3 = numParam(tr[3], 12);
          const h = Math.max(6, Math.hypot(tr2, tr3));
          spans.push({
            str: cleaned,
            x: numParam(tr[4], 0),
            y: numParam(tr[5], 0),
            width: Math.max(0, numParam(rawItem.width, 0)),
            height: h,
            hasEOL: Boolean(rawItem.hasEOL),
          });
        }

        if (spans.length === 0) {
          pages.push('');
          continue;
        }

        // Group spans onto horizontal text lines by Y coordinate
        const lines: Array<{ y: number; xMin: number; height: number; spans: PdfSpan[]; text: string }> = [];
        const sorted = [...spans].sort((a, b) => b.y - a.y || a.x - b.x);
        for (const sp of sorted) {
          const current = lines[lines.length - 1];
          if (current && Math.abs(sp.y - current.y) <= Math.max(2.5, current.height * 0.48)) {
            current.spans.push(sp);
          } else {
            lines.push({ y: sp.y, xMin: sp.x, height: sp.height, spans: [sp], text: '' });
          }
        }

        for (const line of lines) {
          line.spans.sort((a, b) => a.x - b.x);
          line.xMin = line.spans[0]?.x ?? 0;
          let out = '';
          let prevEndX: number | null = null;
          for (const sp of line.spans) {
            const piece = sp.str;
            if (!piece) continue;
            if (prevEndX !== null) {
              const gap = sp.x - prevEndX;
              if (shouldInsertSpaceBetween(out, piece, gap, line.height)) {
                out += ' ';
              }
            }
            out += piece;
            prevEndX = sp.x + sp.width;
          }
          line.text = out.replace(/[ \t]+/g, ' ').trim();
        }

        const nonEmptyLines = lines.filter((l) => l.text.length > 0);
        if (nonEmptyLines.length === 0) {
          pages.push('');
          continue;
        }

        // Compute baseline median line spacing to detect genuine paragraph breaks
        const deltas: number[] = [];
        for (let i = 1; i < nonEmptyLines.length; i += 1) {
          const dy = nonEmptyLines[i - 1]!.y - nonEmptyLines[i]!.y;
          if (dy > 2) deltas.push(dy);
        }
        deltas.sort((a, b) => a - b);
        const medianLeading = deltas.length > 0 ? deltas[Math.floor(deltas.length * 0.4)]! : 14;
        const minX = Math.min(...nonEmptyLines.map((l) => l.xMin));

        const paragraphs: string[] = [];
        let buf = nonEmptyLines[0]!.text;
        for (let i = 1; i < nonEmptyLines.length; i += 1) {
          const prev = nonEmptyLines[i - 1]!;
          const curr = nonEmptyLines[i]!;
          const dy = prev.y - curr.y;
          const startsItem = /^(?:\d{1,3}\.|[a-zA-Z]\)|[-•*]\s)/.test(curr.text);
          const significantGap = dy > medianLeading * 1.35;
          const centeredOrIndentedBreak =
            (curr.xMin - minX > 36 || prev.xMin - minX > 36) && /[.?!:]$/.test(prev.text);

          if (startsItem || significantGap || centeredOrIndentedBreak) {
            paragraphs.push(buf.trim());
            buf = curr.text;
          } else {
            buf += ` ${curr.text}`;
          }
        }
        if (buf.trim()) paragraphs.push(buf.trim());
        pages.push(paragraphs.join('\n\n'));
      } finally {
        page.cleanup?.();
      }
    }
    return pages;
  } finally {
    await loadingTask.destroy();
  }
}

export const runPdfExtractText: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Extract PDF Text requires one PDF file.');
  onProgress?.({ jobId, stage: 'initializing', percent: 20, message: 'Loading PDF text extractor' });
  const pages = await extractPageTexts(getInputBytes(input));

  const format = rawParams.targetFormat === 'markdown' || rawParams.targetFormat === 'json' ? rawParams.targetFormat : 'text';
  let outText: string;
  let mime: string;
  let ext: string;

  if (format === 'json') {
    outText = `${JSON.stringify({ filename: input.name, pageCount: pages.length, pages: pages.map((text, i) => ({ page: i + 1, text })) }, null, 2)}\n`;
    mime = 'application/json';
    ext = 'json';
  } else if (format === 'markdown') {
    outText =
      pages.length === 1
        ? `${pages[0] || ''}\n`
        : `${pages.map((text, i) => `## Page ${i + 1}\n\n${text || '_(empty page)_'}`).join('\n\n')}\n`;
    mime = 'text/markdown';
    ext = 'md';
  } else {
    outText =
      pages.length === 1
        ? `${pages[0] || ''}\n`
        : `${pages.map((text, i) => `--- Page ${i + 1} ---\n${text}`).join('\n\n')}\n`;
    mime = 'text/plain';
    ext = 'txt';
  }

  const encoded = UTF8_ENCODER.encode(outText);
  return [
    {
      id: `${jobId}-text`,
      filename: replaceExtension(input.name, ext),
      mime,
      bytes: toArrayBuffer(encoded),
      previewKind: 'code',
      previewData: {
        text: outText,
        sourceFormat: 'pdf',
        targetFormat: format,
        mode: 'extracted-text',
        lineCount: outText.split(/\r?\n/).length,
        byteSize: encoded.byteLength,
      },
    },
  ];
};

function decodePdfImageXObject(stream: PDFRawStream): { ext: string; mime: string; bytes: Uint8Array } | null {
  const subtype = stream.dict.get(PDFName.of('Subtype'));
  if (subtype !== PDFName.of('Image')) return null;
  const filter = stream.dict.get(PDFName.of('Filter'));

  if (filter === PDFName.of('DCTDecode')) {
    return { ext: 'jpg', mime: 'image/jpeg', bytes: stream.contents };
  }

  const wObj = stream.dict.get(PDFName.of('Width'));
  const hObj = stream.dict.get(PDFName.of('Height'));
  const width = wObj instanceof PDFNumber ? wObj.asNumber() : 0;
  const height = hObj instanceof PDFNumber ? hObj.asNumber() : 0;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;

  const pixelCount = width * height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > MAX_IMAGE_XOBJECT_PIXELS) {
    throw new Error(
      `Embedded PDF image (${width}x${height}) exceeds ${MAX_IMAGE_XOBJECT_PIXELS} pixel browser safety ceiling.`,
    );
  }

  const isFlate = filter === PDFName.of('FlateDecode');
  if (filter && !isFlate) return null;

  const raw = isFlate ? unzlibSync(stream.contents) : stream.contents;
  const colorSpace = stream.dict.get(PDFName.of('ColorSpace'));

  const rgba = new Uint8Array(pixelCount * 4);
  if (raw.length === pixelCount * 3 || (colorSpace === PDFName.of('DeviceRGB') && raw.length >= pixelCount * 3)) {
    for (let i = 0; i < pixelCount; i += 1) {
      rgba[i * 4] = raw[i * 3]!;
      rgba[i * 4 + 1] = raw[i * 3 + 1]!;
      rgba[i * 4 + 2] = raw[i * 3 + 2]!;
      rgba[i * 4 + 3] = 255;
    }
    return { ext: 'png', mime: 'image/png', bytes: encodeRgbaPng(rgba, width, height) };
  }
  if (raw.length === pixelCount || colorSpace === PDFName.of('DeviceGray')) {
    for (let i = 0; i < pixelCount; i += 1) {
      const g = raw[i] ?? 0;
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    }
    return { ext: 'png', mime: 'image/png', bytes: encodeRgbaPng(rgba, width, height) };
  }
  if (raw.length === pixelCount * 4) {
    return { ext: 'png', mime: 'image/png', bytes: encodeRgbaPng(raw, width, height) };
  }
  return null;
}

export const runPdfExtractImages: LocalToolHandler = async (jobId, inputs, _rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Extract PDF Images requires one PDF file.');
  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Scanning PDF image XObjects' });

  const doc = await loadPdfDocument(getInputBytes(input), input.name);
  const extracted: Array<{ name: string; mime: string; bytes: Uint8Array }> = [];
  let idx = 0;

  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      const decoded = decodePdfImageXObject(obj);
      if (decoded) {
        idx += 1;
        extracted.push({
          name: `image-${String(idx).padStart(3, '0')}.${decoded.ext}`,
          mime: decoded.mime,
          bytes: decoded.bytes,
        });
      }
    }
  }

  if (extracted.length === 0) {
    throw new Error('No embedded JPEG or Flate raster images were found in this PDF. Try PDF to Images to rasterize pages.');
  }

  if (extracted.length === 1) {
    const only = extracted[0]!;
    return [
      {
        id: `${jobId}-img-1`,
        filename: only.name,
        mime: only.mime,
        bytes: toArrayBuffer(only.bytes),
        previewKind: 'image',
        previewData: {
          engineUsed: 'pdf-lib XObject stream extractor',
          items: [
            {
              filename: only.name,
              mime: only.mime,
              width: 0,
              height: 0,
              originalByteSize: getInputBytes(input).byteLength,
              outputByteSize: only.bytes.byteLength,
            },
          ],
        },
      },
    ];
  }

  const zipMap: Record<string, Uint8Array> = {};
  for (const item of extracted) zipMap[item.name] = item.bytes;
  return [buildZipOutputArtifact(`${jobId}-images-zip`, `${input.name.replace(/\.pdf$/i, '')}-images.zip`, zipMap)];
};

export const runPdfMetadataEditor: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('PDF Metadata Editor requires one PDF file.');
  const bytes = getInputBytes(input);
  const mode = rawParams.mode === 'update' || rawParams.mode === 'strip' ? rawParams.mode : 'inspect';

  const doc = await loadPdfDocument(bytes, input.name);

  if (mode === 'inspect') {
    onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Reading PDF properties and outline' });
    const { loadingTask, doc: jsDoc } = await openPdfJs(bytes);
    let outline: unknown = null;
    try {
      outline = await jsDoc.getOutline();
    } finally {
      await loadingTask.destroy();
    }
    const report = {
      filename: input.name,
      pageCount: doc.getPageCount(),
      byteSize: bytes.byteLength,
      metadata: {
        title: doc.getTitle() ?? '',
        author: doc.getAuthor() ?? '',
        subject: doc.getSubject() ?? '',
        keywords: doc.getKeywords() ?? '',
        creator: doc.getCreator() ?? '',
        producer: doc.getProducer() ?? '',
        creationDate: doc.getCreationDate()?.toISOString() ?? '',
        modificationDate: doc.getModificationDate()?.toISOString() ?? '',
      },
      outline: outline ?? [],
    };
    const json = `${JSON.stringify(report, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(json);
    return [
      {
        id: `${jobId}-meta`,
        filename: `${input.name.replace(/\.pdf$/i, '')}-metadata.json`,
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: json,
          sourceFormat: 'pdf',
          targetFormat: 'json',
          mode: 'pdf-metadata',
          lineCount: json.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'processing', percent: 65, message: 'Updating PDF document dictionary' });
  if (mode === 'strip') {
    doc.setTitle('');
    doc.setAuthor('');
    doc.setSubject('');
    doc.setKeywords([]);
    doc.setCreator('');
    doc.setProducer('');
  } else {
    const str = (k: string) => (typeof rawParams[k] === 'string' ? rawParams[k].trim() : '');
    if (str('title')) doc.setTitle(str('title'));
    if (str('author')) doc.setAuthor(str('author'));
    if (str('subject')) doc.setSubject(str('subject'));
    if (str('keywords')) doc.setKeywords(str('keywords').split(',').map((s) => s.trim()).filter(Boolean));
    if (str('creator')) doc.setCreator(str('creator'));
  }
  const saved = await doc.save();
  return [
    {
      id: `${jobId}-pdf-meta`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-meta.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: doc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: mode === 'strip' ? 'Stripped document metadata fields cleanly.' : 'Updated PDF Info dictionary metadata.',
      },
    },
  ];
};

const TARGET_SIZES: Record<string, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
  legal: [612, 1008],
  a3: [841.89, 1190.55],
};

export const runPdfCropResize: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Crop & Resize PDF requires one PDF file.');
  const bytes = getInputBytes(input);
  const srcDoc = await loadPdfDocument(bytes, input.name);

  const cropTop = Math.max(0, numParam(rawParams.cropTopPt, 0));
  const cropRight = Math.max(0, numParam(rawParams.cropRightPt, 0));
  const cropBottom = Math.max(0, numParam(rawParams.cropBottomPt, 0));
  const cropLeft = Math.max(0, numParam(rawParams.cropLeftPt, 0));
  const targetSize = typeof rawParams.targetSize === 'string' ? rawParams.targetSize : 'keep';

  const pages = srcDoc.getPages();
  for (const page of pages) {
    const { x, y, width, height } = page.getMediaBox();
    const nextW = Math.max(36, width - cropLeft - cropRight);
    const nextH = Math.max(36, height - cropTop - cropBottom);
    page.setCropBox(x + cropLeft, y + cropBottom, nextW, nextH);
  }

  let outDoc = srcDoc;
  if (targetSize !== 'keep' && TARGET_SIZES[targetSize]) {
    onProgress?.({ jobId, stage: 'processing', percent: 65, message: `Normalizing pages to ${targetSize.toUpperCase()}` });
    const [baseW, baseH] = TARGET_SIZES[targetSize]!;
    outDoc = await PDFDocument.create();
    const embeddedPages = await outDoc.embedPages(pages);
    for (const embedded of embeddedPages) {
      const isLandscape = embedded.width > embedded.height;
      const pageW = isLandscape ? baseH : baseW;
      const pageH = isLandscape ? baseW : baseH;
      const targetPage = outDoc.addPage([pageW, pageH]);
      const scale = Math.min(pageW / embedded.width, pageH / embedded.height);
      const drawW = embedded.width * scale;
      const drawH = embedded.height * scale;
      targetPage.drawPage(embedded, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH,
      });
    }
  }

  const saved = await outDoc.save();
  return [
    {
      id: `${jobId}-crop`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-cropped.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: outDoc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Applied CropBox insets (${cropTop}/${cropRight}/${cropBottom}/${cropLeft} pt)${targetSize !== 'keep' ? ` and resized to ${targetSize.toUpperCase()}` : ''}.`,
      },
    },
  ];
};

export const runPdfNupBooklet: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('N-Up & Booklet PDF requires one PDF file.');
  const bytes = getInputBytes(input);
  const srcDoc = await loadPdfDocument(bytes, input.name);
  const layout = typeof rawParams.layout === 'string' ? rawParams.layout : '2up';
  const orientation = rawParams.orientation === 'portrait' ? 'portrait' : 'landscape';

  const sheetW = orientation === 'landscape' ? 841.89 : 595.28;
  const sheetH = orientation === 'landscape' ? 595.28 : 841.89;
  const srcCount = srcDoc.getPageCount();
  const outDoc = await PDFDocument.create();

  if (layout === 'booklet') {
    onProgress?.({ jobId, stage: 'processing', percent: 55, message: 'Computing saddle-stitch booklet signatures' });
    const padded = Math.ceil(srcCount / 4) * 4;
    const embedded = await outDoc.embedPages(srcDoc.getPages());
    const halfW = sheetW / 2;
    for (let i = 0; i < padded / 2; i += 1) {
      const sheet = outDoc.addPage([sheetW, sheetH]);
      const leftIdx = i % 2 === 0 ? padded - 1 - i : i;
      const rightIdx = i % 2 === 0 ? i : padded - 1 - i;
      for (const [slot, idx] of [[0, leftIdx], [1, rightIdx]] as const) {
        if (idx < embedded.length) {
          const ep = embedded[idx]!;
          const scale = Math.min((halfW - 24) / ep.width, (sheetH - 24) / ep.height);
          sheet.drawPage(ep, {
            x: slot * halfW + (halfW - ep.width * scale) / 2,
            y: (sheetH - ep.height * scale) / 2,
            width: ep.width * scale,
            height: ep.height * scale,
          });
        }
      }
    }
  } else {
    const [cols, rows] = layout === '4up' ? [2, 2] : layout === '6up' ? [3, 2] : [2, 1];
    const perSheet = cols * rows;
    const embedded = await outDoc.embedPages(srcDoc.getPages());
    const cellW = sheetW / cols;
    const cellH = sheetH / rows;
    onProgress?.({ jobId, stage: 'processing', percent: 60, message: `Arranging ${cols}x${rows} pages per sheet` });

    for (let i = 0; i < embedded.length; i += perSheet) {
      const sheet = outDoc.addPage([sheetW, sheetH]);
      for (let slot = 0; slot < perSheet && i + slot < embedded.length; slot += 1) {
        const ep = embedded[i + slot]!;
        const col = slot % cols;
        const row = rows - 1 - Math.floor(slot / cols);
        const scale = Math.min((cellW - 20) / ep.width, (cellH - 20) / ep.height);
        sheet.drawPage(ep, {
          x: col * cellW + (cellW - ep.width * scale) / 2,
          y: row * cellH + (cellH - ep.height * scale) / 2,
          width: ep.width * scale,
          height: ep.height * scale,
        });
      }
    }
  }

  const saved = await outDoc.save();
  return [
    {
      id: `${jobId}-nup`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-${layout}.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: outDoc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Imposed ${srcCount} source page(s) into ${outDoc.getPageCount()} sheet(s) using ${layout}.`,
      },
    },
  ];
};

export const runPdfOverlayStamp: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) {
    throw new Error('Overlay & Sign PDF requires 2 inputs: Slot A = Base PDF, Slot B = Overlay PDF or PNG/JPG Signature.');
  }
  const [baseInput, stampInput] = [inputs[0]!, inputs[1]!];
  const baseBytes = getInputBytes(baseInput);
  const stampBytes = getInputBytes(stampInput);
  const doc = await loadPdfDocument(baseBytes, baseInput.name);
  const opacity = Math.max(0.1, Math.min(1, numParam(rawParams.opacity, 90) / 100));
  const scale = Math.max(0.1, Math.min(2, numParam(rawParams.scale, 0.35)));
  const position = typeof rawParams.position === 'string' ? rawParams.position : 'bottom-right';
  const targetPages = parsePageRanges(typeof rawParams.pageRanges === 'string' ? rawParams.pageRanges : '', doc.getPageCount());

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Stamping overlay onto target pages' });

  if (stampInput.mime === 'application/pdf') {
    const overlaySrc = await loadPdfDocument(stampBytes, stampInput.name);
    const [overlayPage] = await doc.embedPages([overlaySrc.getPage(0)]);
    if (!overlayPage) throw new Error('Overlay PDF has no pages.');
    for (const pIdx of targetPages) {
      const page = doc.getPage(pIdx);
      const { width, height } = page.getSize();
      page.drawPage(overlayPage, { x: 0, y: 0, width, height, opacity });
    }
  } else {
    const img =
      stampInput.mime === 'image/jpeg'
        ? await doc.embedJpg(stampBytes)
        : await doc.embedPng(stampBytes);
    for (const pIdx of targetPages) {
      const page = doc.getPage(pIdx);
      const { width, height } = page.getSize();
      const drawW = Math.min(width * 0.85, img.width * scale);
      const drawH = drawW * (img.height / Math.max(1, img.width));
      const pad = 32;
      let x = width - drawW - pad;
      let y = pad;
      if (position === 'center') {
        x = (width - drawW) / 2;
        y = (height - drawH) / 2;
      } else if (position === 'bottom-left') {
        x = pad;
        y = pad;
      } else if (position === 'top-right') {
        x = width - drawW - pad;
        y = height - drawH - pad;
      }
      page.drawImage(img, { x, y, width: drawW, height: drawH, opacity });
    }
  }

  const saved = await doc.save();
  return [
    {
      id: `${jobId}-stamped`,
      filename: `${baseInput.name.replace(/\.pdf$/i, '')}-stamped.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: doc.getPageCount(),
        originalByteSize: baseBytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Applied ${stampInput.name} across ${targetPages.length} page(s).`,
      },
    },
  ];
};

export const runPdfHeaderFooterBates: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Header, Footer & Bates PDF requires one PDF file.');
  const bytes = getInputBytes(input);
  const doc = await loadPdfDocument(bytes, input.name);
  const font = await doc.embedFont(StandardFonts.Helvetica);

  const headerText = typeof rawParams.headerText === 'string' ? rawParams.headerText : '';
  const footerText = typeof rawParams.footerText === 'string' ? rawParams.footerText : '';
  const batesPrefix = typeof rawParams.batesPrefix === 'string' ? rawParams.batesPrefix.trim() : '';
  const batesStart = Math.max(1, Math.round(numParam(rawParams.batesStart, 1)));
  const fontSize = Math.max(7, Math.min(20, numParam(rawParams.fontSize, 10)));

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Applying headers, footers, and Bates IDs' });
  const pages = doc.getPages();
  pages.forEach((page, i) => {
    const { width, height } = page.getSize();
    const vars = (tpl: string) =>
      toWinAnsiSafe(tpl.replace(/\{page\}/gi, String(i + 1)).replace(/\{total\}/gi, String(pages.length)));

    if (headerText.trim()) {
      page.drawText(vars(headerText), { x: 36, y: height - 26, size: fontSize, font, color: rgb(0.25, 0.28, 0.34) });
    }
    if (footerText.trim()) {
      page.drawText(vars(footerText), { x: 36, y: 18, size: fontSize, font, color: rgb(0.25, 0.28, 0.34) });
    }
    if (batesPrefix) {
      const bates = toWinAnsiSafe(`${batesPrefix}-${String(batesStart + i).padStart(5, '0')}`);
      const w = font.widthOfTextAtSize(bates, fontSize);
      page.drawText(bates, { x: width - w - 36, y: 18, size: fontSize, font, color: rgb(0.06, 0.46, 0.43) });
    }
  });

  const saved = await doc.save();
  return [
    {
      id: `${jobId}-bates`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-numbered.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: pages.length,
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Stamped ${pages.length} page(s) with header/footer and Bates numbering.`,
      },
    },
  ];
};

export const runPdfFormsFlatten: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('PDF Form Inspector & Flattener requires one PDF file.');
  const bytes = getInputBytes(input);
  const doc = await loadPdfDocument(bytes, input.name);
  const form = doc.getForm();
  const fields = form.getFields();
  const action = rawParams.action === 'fill-flatten' || rawParams.action === 'flatten-only' ? rawParams.action : 'inspect';

  if (action === 'inspect') {
    const schema = fields.map((f) => ({
      name: f.getName(),
      type:
        f instanceof PDFCheckBox
          ? 'checkbox'
          : f instanceof PDFDropdown
            ? 'dropdown'
            : f instanceof PDFRadioGroup
              ? 'radio'
              : f instanceof PDFTextField
                ? 'text'
                : 'other',
      value:
        f instanceof PDFTextField
          ? f.getText() ?? ''
          : f instanceof PDFCheckBox
            ? f.isChecked()
            : f instanceof PDFDropdown
              ? f.getSelected()
              : null,
    }));
    const json = `${JSON.stringify({ filename: input.name, fieldCount: schema.length, fields: schema }, null, 2)}\n`;
    const encoded = UTF8_ENCODER.encode(json);
    return [
      {
        id: `${jobId}-form-schema`,
        filename: `${input.name.replace(/\.pdf$/i, '')}-fields.json`,
        mime: 'application/json',
        bytes: toArrayBuffer(encoded),
        previewKind: 'code',
        previewData: {
          text: json,
          sourceFormat: 'pdf',
          targetFormat: 'json',
          mode: 'acroform-schema',
          lineCount: json.split(/\r?\n/).length,
          byteSize: encoded.byteLength,
        },
      },
    ];
  }

  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Updating and flattening AcroForm fields' });
  const rawFill = typeof rawParams.fieldValuesJson === 'string' ? rawParams.fieldValuesJson.trim() : '';
  if (action === 'fill-flatten' && rawFill) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawFill);
    } catch (err) {
      throw new Error(
        `Invalid fieldValuesJson payload: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('fieldValuesJson must be a JSON object mapping field names to values.');
    }
    const values = parsed as Record<string, unknown>;
    for (const [k, v] of Object.entries(values)) {
      try {
        const f = form.getField(k);
        if (f instanceof PDFTextField) f.setText(String(v ?? ''));
        else if (f instanceof PDFCheckBox) (v ? f.check() : f.uncheck());
        else if (f instanceof PDFDropdown) f.select(String(v ?? ''));
        else if (f instanceof PDFRadioGroup) f.select(String(v ?? ''));
      } catch {
        // Ignore unmatched field keys
      }
    }
  }
  form.flatten();
  const saved = await doc.save();

  return [
    {
      id: `${jobId}-flattened`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-flattened.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: doc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Flattened ${fields.length} interactive AcroForm field(s) into static PDF pages.`,
      },
    },
  ];
};

export const runPdfRedactSanitize: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Redact & Sanitize PDF requires one PDF file.');
  const applyRedaction = rawParams.applyBox !== false;
  if (applyRedaction && typeof OffscreenCanvas === 'undefined') {
    throw new Error(
      'Irreversible rasterized PDF redaction requires a browser OffscreenCanvas context (canvas is unavailable in headless Node). Run in the browser worker or use server Ghostscript/PyMuPDF instead.',
    );
  }

  const bytes = getInputBytes(input);
  const srcDoc = await loadPdfDocument(bytes, input.name);
  const totalPages = srcDoc.getPageCount();
  const targetIndices = new Set(
    parsePageRanges(typeof rawParams.pageRanges === 'string' ? rawParams.pageRanges : '1', totalPages),
  );

  const xPct = Math.max(0, Math.min(100, numParam(rawParams.xPct, 10)));
  const yPct = Math.max(0, Math.min(100, numParam(rawParams.yPct, 10)));
  const wPct = Math.max(1, Math.min(100, numParam(rawParams.wPct, 40)));
  const hPct = Math.max(1, Math.min(100, numParam(rawParams.hPct, 10)));

  const outDoc = await PDFDocument.create();
  let rasterizedCount = 0;

  if (applyRedaction) {
    onProgress?.({ jobId, stage: 'processing', percent: 45, message: 'Rasterizing redacted pages permanently' });
    const { loadingTask, doc: jsDoc } = await openPdfJs(bytes);
    try {
      for (let idx = 0; idx < totalPages; idx += 1) {
        if (!targetIndices.has(idx)) {
          const [copied] = await outDoc.copyPages(srcDoc, [idx]);
          outDoc.addPage(copied!);
          continue;
        }
        const jsPage = await jsDoc.getPage(idx + 1);
        try {
          const vp = jsPage.getViewport({ scale: 2.0 });
          const canvas = new OffscreenCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Could not acquire canvas context for PDF redaction.');
          await jsPage.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport: vp }).promise;
          ctx.fillStyle = '#000000';
          ctx.fillRect(
            (xPct / 100) * canvas.width,
            (yPct / 100) * canvas.height,
            (wPct / 100) * canvas.width,
            (hPct / 100) * canvas.height,
          );
          const blob = await canvas.convertToBlob({ type: 'image/png' });
          const png = await outDoc.embedPng(new Uint8Array(await blob.arrayBuffer()));
          const srcSize = srcDoc.getPage(idx).getSize();
          const page = outDoc.addPage([srcSize.width, srcSize.height]);
          page.drawImage(png, { x: 0, y: 0, width: srcSize.width, height: srcSize.height });
          rasterizedCount += 1;
        } finally {
          jsPage.cleanup?.();
        }
      }
    } finally {
      await loadingTask.destroy();
    }
  } else {
    const copied = await outDoc.copyPages(srcDoc, srcDoc.getPageIndices());
    for (const p of copied) {
      outDoc.addPage(p);
    }
  }

  // Strip document metadata cleanly
  outDoc.setTitle('');
  outDoc.setAuthor('');
  outDoc.setSubject('');
  outDoc.setKeywords([]);
  outDoc.setCreator('');
  outDoc.setProducer('');

  const saved = await outDoc.save({ useObjectStreams: true, addDefaultPage: false });
  return [
    {
      id: `${jobId}-sanitized`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-redacted.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: outDoc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Sanitized metadata/revisions across ${totalPages} page(s)${rasterizedCount > 0 ? ` and permanently raster-redacted ${rasterizedCount} page(s)` : ''}.`,
      },
    },
  ];
};

export const runPdfRemoveBlank: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Remove Blank PDF Pages requires one PDF file.');
  const bytes = getInputBytes(input);
  const srcDoc = await loadPdfDocument(bytes, input.name);
  const { loadingTask, doc: jsDoc, OPS } = await openPdfJs(bytes);
  const nonBlankIndices: number[] = [];
  const whitenessThreshold = Math.max(0.85, Math.min(0.999, numParam(rawParams.whiteThreshold, 0.995)));

  try {
    for (let p = 1; p <= jsDoc.numPages; p += 1) {
      onProgress?.({
        jobId,
        stage: 'processing',
        percent: Math.round((p / jsDoc.numPages) * 75) + 15,
        message: `Scanning page ${p} of ${jsDoc.numPages}`,
      });
      const page = await jsDoc.getPage(p);
      try {
        if (typeof OffscreenCanvas !== 'undefined') {
          const vp = page.getViewport({ scale: 0.25 });
          const canvas = new OffscreenCanvas(Math.max(8, Math.ceil(vp.width)), Math.max(8, Math.ceil(vp.height)));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvas: canvas as unknown as HTMLCanvasElement, viewport: vp }).promise;
            const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let whitePx = 0;
            const totalPx = canvas.width * canvas.height;
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i]! >= 245 && pixels[i + 1]! >= 245 && pixels[i + 2]! >= 245) whitePx += 1;
            }
            if (whitePx / totalPx < whitenessThreshold) nonBlankIndices.push(p - 1);
            continue;
          }
        }
        const text = await page.getTextContent();
        const ops = await page.getOperatorList();
        const hasContent =
          text.items.some((item) => 'str' in item && item.str.trim().length > 0) ||
          ops.fnArray.some((fn) => fn === OPS.paintImageXObject || fn === OPS.fill || fn === OPS.stroke);
        if (hasContent) nonBlankIndices.push(p - 1);
      } finally {
        page.cleanup?.();
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  if (nonBlankIndices.length === 0) {
    throw new Error('All pages appeared blank under the configured threshold.');
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(srcDoc, nonBlankIndices);
  copied.forEach((p) => outDoc.addPage(p));
  const saved = await outDoc.save();

  return [
    {
      id: `${jobId}-trimmed`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-no-blanks.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: outDoc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Kept ${nonBlankIndices.length} of ${jsDoc.numPages} page(s); removed ${jsDoc.numPages - nonBlankIndices.length} blank page(s).`,
      },
    },
  ];
};

export const runPdfCompare: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) throw new Error('Compare PDFs requires 2 PDF files.');
  const [left, right] = [inputs[0]!, inputs[1]!];

  onProgress?.({ jobId, stage: 'processing', percent: 45, message: 'Extracting text from both PDFs' });
  const [leftPages, rightPages] = await Promise.all([
    extractPageTexts(getInputBytes(left)),
    extractPageTexts(getInputBytes(right)),
  ]);

  const leftText = leftPages.map((t, i) => `[Page ${i + 1}] ${t}`).join('\n');
  const rightText = rightPages.map((t, i) => `[Page ${i + 1}] ${t}`).join('\n');
  const patch = structuredPatch(left.name, right.name, leftText, rightText, 'Original', 'Revised', { context: 2 });
  const viewMode = rawParams.viewMode === 'unified' ? 'unified' : 'split';

  let additions = 0;
  let deletions = 0;
  const hunks: DiffHunkData[] = patch.hunks.map((h) => {
    let oldLine = h.oldStart;
    let newLine = h.newStart;
    const lines: DiffLineEntry[] = [];
    for (const raw of h.lines) {
      const marker = raw[0];
      const content = raw.slice(1);
      if (marker === '+') {
        additions += 1;
        lines.push({ type: 'add', oldLineNumber: null, newLineNumber: newLine++, content });
      } else if (marker === '-') {
        deletions += 1;
        lines.push({ type: 'remove', oldLineNumber: oldLine++, newLineNumber: null, content });
      } else {
        lines.push({ type: 'context', oldLineNumber: oldLine++, newLineNumber: newLine++, content });
      }
    }
    return {
      header: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
      lines,
    };
  });

  const patchLines = [`--- ${left.name}`, `+++ ${right.name}`];
  for (const h of hunks) {
    patchLines.push(h.header);
    for (const l of h.lines) {
      patchLines.push(`${l.type === 'add' ? '+' : l.type === 'remove' ? '-' : ' '}${l.content}`);
    }
  }
  const patchText = `${patchLines.join('\n')}\n`;
  const encoded = UTF8_ENCODER.encode(patchText);

  return [
    {
      id: `${jobId}-pdf-diff`,
      filename: `${left.name.replace(/\.pdf$/i, '')}-diff.patch`,
      mime: 'text/x-patch',
      bytes: toArrayBuffer(encoded),
      previewKind: 'diff',
      previewData: {
        leftName: left.name,
        rightName: right.name,
        viewMode,
        additions,
        deletions,
        identical: additions === 0 && deletions === 0,
        patchText,
        hunks,
      },
    },
  ];
};
