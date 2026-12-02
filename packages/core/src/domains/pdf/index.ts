import { zipSync } from 'fflate';
import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import type { ImageCompareEntry, WorkerOutputArtifact } from '../../worker/protocol';

export function parsePageRanges(spec: string, totalPages: number): number[] {
  const trimmed = spec.trim();
  if (!trimmed) {
    return Array.from({ length: totalPages }, (_, i) => i);
  }
  const indices: number[] = [];
  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!token) continue;
    if (token.includes('-')) {
      const [startStr, endStr] = token.split('-').map((s) => s.trim());
      const start = Number(startStr);
      const end = Number(endStr);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
        throw new Error(`Invalid page range "${token}". Use formats like "1-3, 5".`);
      }
      for (let p = start; p <= Math.min(end, totalPages); p += 1) {
        indices.push(p - 1);
      }
    } else {
      const pageNum = Number(token);
      if (!Number.isInteger(pageNum) || pageNum < 1) {
        throw new Error(`Invalid page number "${token}".`);
      }
      if (pageNum <= totalPages) indices.push(pageNum - 1);
    }
  }
  if (indices.length === 0) {
    throw new Error(`No valid pages matched "${spec}" (document has ${totalPages} pages).`);
  }
  return indices;
}

export class WorkerOffscreenCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D OffscreenCanvas context for PDF rendering.');
    }
    return { canvas, context };
  }

  reset(canvasAndContext: { canvas: OffscreenCanvas }, width: number, height: number) {
    canvasAndContext.canvas.width = Math.max(1, width);
    canvasAndContext.canvas.height = Math.max(1, height);
  }

  destroy(canvasAndContext: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (canvasAndContext.canvas) {
      canvasAndContext.canvas.width = 0;
      canvasAndContext.canvas.height = 0;
    }
    canvasAndContext.canvas = null;
    canvasAndContext.context = null;
  }

  getNoAlphaContext(canvas: OffscreenCanvas) {
    return (
      canvas.getContext('2d', { alpha: false, willReadFrequently: true }) ??
      canvas.getContext('2d')
    );
  }

  _createCanvas(width: number, height: number) {
    return new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
  }
}

export const runPdfMerge: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length < 2) {
    throw new Error('Merge PDFs requires at least 2 PDF files.');
  }

  const rawName = typeof rawParams.outputName === 'string' ? rawParams.outputName.trim() : '';
  const filename = rawName
    ? rawName.toLowerCase().endsWith('.pdf')
      ? rawName
      : `${rawName}.pdf`
    : 'merged.pdf';
  const useObjectStreams = rawParams.useObjectStreams !== false;

  const merged = await PDFDocument.create();
  let totalInputBytes = 0;

  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.round(((i + 0.5) / inputs.length) * 80) + 10,
      message: `Merging ${input.name}`,
    });
    const bytes = getInputBytes(input);
    totalInputBytes += bytes.byteLength;
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const copiedPages = await merged.copyPages(doc, doc.getPageIndices());
    for (const page of copiedPages) {
      merged.addPage(page);
    }
  }

  const saved = await merged.save({ useObjectStreams });
  onProgress?.({ jobId, stage: 'writing', percent: 96, message: 'Saving merged PDF' });

  return [
    {
      id: `${jobId}-merged`,
      filename,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: merged.getPageCount(),
        originalByteSize: totalInputBytes,
        outputByteSize: saved.byteLength,
        summaryText: `Merged ${inputs.length} PDFs into ${merged.getPageCount()} pages.`,
      },
    },
  ];
};

interface PageOperation {
  index: number;
  rotation?: number;
}

export const runPdfSplit: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Split PDF requires one PDF input.');

  onProgress?.({ jobId, stage: 'reading', percent: 20, message: 'Loading PDF structure' });
  const bytes = getInputBytes(input);
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const totalPages = srcDoc.getPageCount();

  const pageRangeSpec = typeof rawParams.pageRanges === 'string' ? rawParams.pageRanges.trim() : '';
  const visualOps = Array.isArray(rawParams.pageOperations)
    ? (rawParams.pageOperations as PageOperation[])
    : null;

  let operations: PageOperation[];
  if (pageRangeSpec) {
    operations = parsePageRanges(pageRangeSpec, totalPages).map((idx) => ({
      index: idx,
      rotation: 0,
    }));
  } else if (visualOps && visualOps.length > 0) {
    operations = visualOps.filter((op) => op.index >= 0 && op.index < totalPages);
    if (operations.length === 0) {
      throw new Error('At least one page must remain selected.');
    }
  } else {
    operations = Array.from({ length: totalPages }, (_, index) => ({ index, rotation: 0 }));
  }

  const splitMode = rawParams.splitMode === 'individual-zip' ? 'individual-zip' : 'single';
  onProgress?.({ jobId, stage: 'processing', percent: 60, message: 'Writing selected pages' });

  if (splitMode === 'individual-zip') {
    const zipMap: Record<string, Uint8Array> = {};
    for (let i = 0; i < operations.length; i += 1) {
      const op = operations[i]!;
      const singleDoc = await PDFDocument.create();
      const [page] = await singleDoc.copyPages(srcDoc, [op.index]);
      if (page) {
        if (op.rotation) {
          const currentAngle = page.getRotation().angle;
          page.setRotation(degrees((currentAngle + op.rotation) % 360));
        }
        singleDoc.addPage(page);
      }
      const pageNum = String(op.index + 1).padStart(3, '0');
      zipMap[`page-${pageNum}.pdf`] = await singleDoc.save();
    }
    const zipped = zipSync(zipMap);
    return [
      {
        id: `${jobId}-split-zip`,
        filename: replaceExtension(input.name, 'zip'),
        mime: 'application/zip',
        bytes: toArrayBuffer(zipped),
        previewKind: 'pdf',
        previewData: {
          pageCount: operations.length,
          originalByteSize: bytes.byteLength,
          outputByteSize: zipped.byteLength,
          summaryText: `Split ${operations.length} pages into individual PDFs inside ZIP.`,
        },
      },
    ];
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(
    srcDoc,
    operations.map((o) => o.index),
  );
  for (let i = 0; i < copied.length; i += 1) {
    const page = copied[i]!;
    const rot = operations[i]?.rotation ?? 0;
    if (rot) {
      const currentAngle = page.getRotation().angle;
      page.setRotation(degrees((currentAngle + rot) % 360));
    }
    outDoc.addPage(page);
  }

  const saved = await outDoc.save();
  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Saving PDF' });

  return [
    {
      id: `${jobId}-split`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-organized.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: outDoc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Exported ${outDoc.getPageCount()} of ${totalPages} pages.`,
      },
    },
  ];
};

export const runPdfWatermark: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const pdfInput = inputs.find((i) => i.mime === 'application/pdf') ?? inputs[0];
  if (!pdfInput || pdfInput.mime !== 'application/pdf') {
    throw new Error('Watermark tool requires a primary PDF file.');
  }

  const imageInput = inputs.find((i) => i.mime === 'image/png' || i.mime === 'image/jpeg');
  const text = typeof rawParams.watermarkText === 'string' ? rawParams.watermarkText.trim() : '';
  const addPageNumbers = Boolean(rawParams.addPageNumbers);

  if (!text && !imageInput && !addPageNumbers) {
    throw new Error('Provide watermark text, an image stamp, or enable page numbers.');
  }

  const opacity = Math.max(0.05, Math.min(1, (typeof rawParams.opacity === 'number' ? rawParams.opacity : 25) / 100));
  const fontSize = typeof rawParams.fontSize === 'number' ? rawParams.fontSize : 36;
  const position = typeof rawParams.position === 'string' ? rawParams.position : 'center-diagonal';

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Loading PDF for stamping' });
  const pdfBytes = getInputBytes(pdfInput);
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.HelveticaBold);

  let embeddedStamp = null as Awaited<ReturnType<PDFDocument['embedPng']>> | null;
  if (imageInput) {
    const imgBytes = getInputBytes(imageInput);
    embeddedStamp =
      imageInput.mime === 'image/png'
        ? await doc.embedPng(imgBytes)
        : await doc.embedJpg(imgBytes);
  }

  const pages = doc.getPages();
  const total = pages.length;

  for (let idx = 0; idx < total; idx += 1) {
    const page = pages[idx]!;
    const { width, height } = page.getSize();

    if (text) {
      const textWidth = font.widthOfTextAtSize(text, fontSize);
      if (position === 'top-right') {
        page.drawText(text, {
          x: Math.max(24, width - textWidth - 28),
          y: height - fontSize - 24,
          size: fontSize,
          font,
          color: rgb(0.18, 0.22, 0.24),
          opacity,
        });
      } else if (position === 'bottom-center') {
        page.drawText(text, {
          x: Math.max(24, (width - textWidth) / 2),
          y: 28,
          size: fontSize,
          font,
          color: rgb(0.18, 0.22, 0.24),
          opacity,
        });
      } else {
        page.drawText(text, {
          x: Math.max(24, width / 2 - textWidth * 0.35),
          y: height / 2 - fontSize / 2,
          size: fontSize,
          font,
          color: rgb(0.18, 0.22, 0.24),
          opacity,
          rotate: degrees(35),
        });
      }
    }

    if (embeddedStamp) {
      const dims = embeddedStamp.scaleToFit(Math.min(140, width * 0.25), Math.min(140, height * 0.2));
      page.drawImage(embeddedStamp, {
        x: 28,
        y: height - dims.height - 28,
        width: dims.width,
        height: dims.height,
        opacity,
      });
    }

    if (addPageNumbers) {
      const label = `${idx + 1} / ${total}`;
      const labelW = font.widthOfTextAtSize(label, 10);
      page.drawText(label, {
        x: Math.max(16, width - labelW - 24),
        y: 18,
        size: 10,
        font,
        color: rgb(0.35, 0.37, 0.39),
        opacity: 0.85,
      });
    }
  }

  onProgress?.({ jobId, stage: 'writing', percent: 95, message: 'Saving stamped PDF' });
  const saved = await doc.save();

  return [
    {
      id: `${jobId}-watermarked`,
      filename: `${pdfInput.name.replace(/\.pdf$/i, '')}-watermarked.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: total,
        originalByteSize: pdfBytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Stamped ${total} page(s).`,
      },
    },
  ];
};

export const runPdfCompress: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('Compress PDF requires one PDF input.');

  onProgress?.({ jobId, stage: 'reading', percent: 25, message: 'Reading PDF objects' });
  const bytes = getInputBytes(input);
  const srcDoc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const stripMetadata = rawParams.stripMetadata !== false;
  const useObjectStreams = rawParams.useObjectStreams !== false;

  // Rebuild into a clean PDFDocument to prune unreferenced incremental revisions
  const cleanDoc = await PDFDocument.create();
  const copied = await cleanDoc.copyPages(srcDoc, srcDoc.getPageIndices());
  for (const page of copied) {
    cleanDoc.addPage(page);
  }

  if (!stripMetadata) {
    const title = srcDoc.getTitle();
    const author = srcDoc.getAuthor();
    if (title) cleanDoc.setTitle(title);
    if (author) cleanDoc.setAuthor(author);
  }

  onProgress?.({ jobId, stage: 'processing', percent: 75, message: 'Writing compressed object streams' });
  const saved = await cleanDoc.save({ useObjectStreams, addDefaultPage: false });

  return [
    {
      id: `${jobId}-compressed`,
      filename: `${input.name.replace(/\.pdf$/i, '')}-optimized.pdf`,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: cleanDoc.getPageCount(),
        originalByteSize: bytes.byteLength,
        outputByteSize: saved.byteLength,
        summaryText: `Optimized ${cleanDoc.getPageCount()} pages (${stripMetadata ? 'metadata stripped' : 'metadata preserved'}).`,
      },
    },
  ];
};

export const runPdfToImages: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  const input = inputs[0];
  if (!input) throw new Error('PDF to Images requires one PDF file.');
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('OffscreenCanvas is unavailable in this environment for rasterizing PDF pages.');
  }

  const pdfBytes = getInputBytes(input);
  const format = rawParams.format === 'jpeg' ? 'jpeg' : 'png';
  const targetMime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
  const ext = format === 'jpeg' ? 'jpg' : 'png';
  const scale = typeof rawParams.scale === 'number' ? Math.max(0.5, Math.min(4, rawParams.scale)) : 1.5;
  const quality = Math.max(0.4, Math.min(1, (typeof rawParams.quality === 'number' ? rawParams.quality : 88) / 100));
  const rangeSpec = typeof rawParams.pageRanges === 'string' ? rawParams.pageRanges : '';

  onProgress?.({ jobId, stage: 'initializing', percent: 15, message: 'Loading PDF.js renderer' });
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (typeof window === 'undefined' && typeof self !== 'undefined') {
    pdfjs.GlobalWorkerOptions.workerSrc = '/wasm/pdf/pdf.worker.min.mjs';
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    isOffscreenCanvasSupported: true,
    disableFontFace: true,
    CanvasFactory: WorkerOffscreenCanvasFactory,
  });

  const renderedImages: Array<{ name: string; bytes: Uint8Array; width: number; height: number }> = [];

  try {
    const pdf = await loadingTask.promise;
    const pageIndices = parsePageRanges(rangeSpec, pdf.numPages);

    for (let i = 0; i < pageIndices.length; i += 1) {
      const zeroIdx = pageIndices[i]!;
      onProgress?.({
        jobId,
        stage: 'processing',
        percent: Math.round(((i + 0.5) / pageIndices.length) * 75) + 15,
        message: `Rendering page ${zeroIdx + 1} of ${pdf.numPages}`,
      });

      const page = await pdf.getPage(zeroIdx + 1);
      try {
        const viewport = page.getViewport({ scale });
        const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        await page.render({
          canvas: canvas as unknown as HTMLCanvasElement,
          viewport,
        }).promise;

        const blob = await canvas.convertToBlob({ type: targetMime, quality });
        const outBytes = new Uint8Array(await blob.arrayBuffer());
        const padded = String(zeroIdx + 1).padStart(3, '0');
        renderedImages.push({
          name: `${input.name.replace(/\.pdf$/i, '')}-page-${padded}.${ext}`,
          bytes: outBytes,
          width: canvas.width,
          height: canvas.height,
        });
      } finally {
        page.cleanup?.();
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  if (renderedImages.length === 1) {
    const first = renderedImages[0]!;
    const item: ImageCompareEntry = {
      filename: first.name,
      mime: targetMime,
      width: first.width,
      height: first.height,
      originalByteSize: pdfBytes.byteLength,
      outputByteSize: first.bytes.byteLength,
    };
    return [
      {
        id: `${jobId}-page-1`,
        filename: first.name,
        mime: targetMime,
        bytes: toArrayBuffer(first.bytes),
        previewKind: 'image',
        previewData: {
          engineUsed: 'pdfjs-dist + OffscreenCanvas',
          items: [item],
        },
      },
    ];
  }

  const zipMap: Record<string, Uint8Array> = {};
  const outputs: WorkerOutputArtifact[] = [];
  for (const img of renderedImages) {
    zipMap[img.name] = img.bytes;
  }
  const zipped = zipSync(zipMap);
  outputs.push({
    id: `${jobId}-pages-zip`,
    filename: `${input.name.replace(/\.pdf$/i, '')}-pages.zip`,
    mime: 'application/zip',
    bytes: toArrayBuffer(zipped),
    previewKind: 'archive',
    previewData: {
      operation: 'create',
      totalEntries: renderedImages.length,
      totalUncompressedBytes: renderedImages.reduce((s, x) => s + x.bytes.byteLength, 0),
      totalCompressedBytes: zipped.byteLength,
      entries: renderedImages.map((img) => ({
        path: img.name,
        size: img.bytes.byteLength,
        compressedSize: img.bytes.byteLength,
        isDirectory: false,
      })),
    },
  });

  return outputs;
};

async function normalizeWebPToPng(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    throw new Error('Embedding WebP images into PDF requires OffscreenCanvas in the browser.');
  }
  const bitmap = await createImageBitmap(new Blob([toArrayBuffer(bytes)], { type: 'image/webp' }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to acquire 2D canvas for WebP conversion.');
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
  return new Uint8Array(await pngBlob.arrayBuffer());
}

export const runImagesToPdf: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length === 0) throw new Error('Images to PDF requires at least one image.');

  const pageSize = typeof rawParams.pageSize === 'string' ? rawParams.pageSize : 'a4';
  const margin =
    typeof rawParams.margin === 'number' && Number.isFinite(rawParams.margin)
      ? Math.max(0, rawParams.margin)
      : 24;
  const rawName = typeof rawParams.outputName === 'string' ? rawParams.outputName.trim() : '';
  const filename = rawName
    ? rawName.toLowerCase().endsWith('.pdf')
      ? rawName
      : `${rawName}.pdf`
    : 'images.pdf';

  const doc = await PDFDocument.create();
  let totalInputBytes = 0;

  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.round(((i + 0.5) / inputs.length) * 80) + 10,
      message: `Embedding ${input.name}`,
    });
    let bytes = getInputBytes(input);
    totalInputBytes += bytes.byteLength;

    let embedded;
    if (input.mime === 'image/jpeg') {
      embedded = await doc.embedJpg(bytes);
    } else if (input.mime === 'image/png') {
      embedded = await doc.embedPng(bytes);
    } else if (input.mime === 'image/webp') {
      bytes = await normalizeWebPToPng(bytes);
      embedded = await doc.embedPng(bytes);
    } else {
      throw new Error(`Unsupported image format "${input.mime}" for Images to PDF.`);
    }

    const imgW = embedded.width;
    const imgH = embedded.height;

    let pageW: number;
    let pageH: number;
    if (pageSize === 'fit') {
      pageW = imgW + margin * 2;
      pageH = imgH + margin * 2;
    } else if (pageSize === 'letter') {
      const isLandscape = imgW > imgH;
      pageW = isLandscape ? 792 : 612;
      pageH = isLandscape ? 612 : 792;
    } else {
      const isLandscape = imgW > imgH;
      pageW = isLandscape ? 841.89 : 595.28;
      pageH = isLandscape ? 595.28 : 841.89;
    }

    const page = doc.addPage([pageW, pageH]);
    const availW = Math.max(10, pageW - margin * 2);
    const availH = Math.max(10, pageH - margin * 2);
    const scale = Math.min(availW / imgW, availH / imgH, 1);
    const drawW = imgW * scale;
    const drawH = imgH * scale;

    page.drawImage(embedded, {
      x: (pageW - drawW) / 2,
      y: (pageH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
  }

  const saved = await doc.save();
  onProgress?.({ jobId, stage: 'writing', percent: 96, message: 'Finalizing PDF' });

  return [
    {
      id: `${jobId}-images-pdf`,
      filename,
      mime: 'application/pdf',
      bytes: toArrayBuffer(saved),
      previewKind: 'pdf',
      previewData: {
        pageCount: doc.getPageCount(),
        originalByteSize: totalInputBytes,
        outputByteSize: saved.byteLength,
        summaryText: `Combined ${inputs.length} image(s) into a ${doc.getPageCount()}-page PDF.`,
      },
    },
  ];
};

import {
  runPdfCompare,
  runPdfCropResize,
  runPdfExtractImages,
  runPdfExtractText,
  runPdfFormsFlatten,
  runPdfHeaderFooterBates,
  runPdfMetadataEditor,
  runPdfNupBooklet,
  runPdfOverlayStamp,
  runPdfRedactSanitize,
  runPdfRemoveBlank,
} from './pdf-pro';

export const PDF_HANDLERS: Record<string, LocalToolHandler> = {
  'pdf-merge': runPdfMerge,
  'pdf-split': runPdfSplit,
  'pdf-watermark': runPdfWatermark,
  'pdf-compress': runPdfCompress,
  'pdf-to-images': runPdfToImages,
  'images-to-pdf': runImagesToPdf,
  'pdf-extract-text': runPdfExtractText,
  'pdf-extract-images': runPdfExtractImages,
  'pdf-metadata-editor': runPdfMetadataEditor,
  'pdf-crop-resize': runPdfCropResize,
  'pdf-nup-booklet': runPdfNupBooklet,
  'pdf-overlay-stamp': runPdfOverlayStamp,
  'pdf-header-footer-bates': runPdfHeaderFooterBates,
  'pdf-forms-flatten': runPdfFormsFlatten,
  'pdf-redact-sanitize': runPdfRedactSanitize,
  'pdf-remove-blank': runPdfRemoveBlank,
  'pdf-compare': runPdfCompare,
};

export function createPdfEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(PDF_HANDLERS, scratch);
}
