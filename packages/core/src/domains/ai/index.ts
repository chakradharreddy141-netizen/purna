import type { ScratchStorage } from '../../storage/opfs';
import {
  createDomainEngineApi,
  getInputBytes,
  replaceExtension,
  toArrayBuffer,
  type LocalToolHandler,
} from '../../tools/runner';
import { parsePageRanges } from '../pdf';

export interface OcrWordBox {
  text: string;
  confidence: number;
  bbox: { x0: number; y0: number; x1: number; y1: number };
}

export interface OcrPageResult {
  sourceName: string;
  pageNumber: number;
  confidence: number;
  text: string;
  words: OcrWordBox[];
}

export function formatOcrResults(
  pages: OcrPageResult[],
  outputFormat: 'txt' | 'md' | 'json',
  language: string,
): { text: string; mime: string; ext: string } {
  if (outputFormat === 'json') {
    const avgConf =
      pages.length > 0
        ? Number((pages.reduce((sum, p) => sum + p.confidence, 0) / pages.length).toFixed(2))
        : 0;
    return {
      text: JSON.stringify(
        {
          language,
          pageCount: pages.length,
          averageConfidence: avgConf,
          pages,
        },
        null,
        2,
      ),
      mime: 'application/json',
      ext: 'json',
    };
  }

  if (outputFormat === 'md') {
    const mdBody = pages
      .map(
        (p) =>
          `## ${p.sourceName} (Page ${p.pageNumber}, Confidence ${p.confidence.toFixed(1)}%)\n\n${p.text.trim()}`,
      )
      .join('\n\n---\n\n');
    return {
      text: `${mdBody}\n`,
      mime: 'text/markdown',
      ext: 'md',
    };
  }

  const plainBody =
    pages.length === 1
      ? pages[0]!.text.trim()
      : pages
          .map((p) => `--- ${p.sourceName} [Page ${p.pageNumber}] ---\n${p.text.trim()}`)
          .join('\n\n');
  return {
    text: `${plainBody}\n`,
    mime: 'text/plain',
    ext: 'txt',
  };
}

let cachedWorkerPromise: Promise<{
  lang: string;
  worker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>;
}> | null = null;

async function getTesseractWorker(
  language: string,
  onStatus?: (progress: number, status: string) => void,
) {
  const origin =
    typeof self !== 'undefined' && self.location ? self.location.origin : '';
  if (!origin) {
    throw new Error('Local Tesseract OCR requires a browser Web Worker context.');
  }

  if (cachedWorkerPromise) {
    const current = await cachedWorkerPromise.catch(() => null);
    if (current && current.lang === language) {
      return current.worker;
    }
    if (current) {
      try {
        await current.worker.terminate();
      } catch {
        // Ignore termination cleanup errors
      }
      cachedWorkerPromise = null;
    }
  }

  cachedWorkerPromise = (async () => {
    const { createWorker, OEM } = await import('tesseract.js');
    const isOfflineEnglish = language === 'eng';
    const worker = await createWorker(language, OEM.LSTM_ONLY, {
      workerBlobURL: false,
      workerPath: `${origin}/wasm/tesseract/worker.min.js`,
      corePath: `${origin}/wasm/tesseract`,
      ...(isOfflineEnglish ? { langPath: `${origin}/wasm/tesseract/lang` } : {}),
      logger: (msg) => {
        if (onStatus && typeof msg.progress === 'number') {
          onStatus(msg.progress, msg.status || 'recognizing');
        }
      },
    });
    return { lang: language, worker };
  })().catch((err) => {
    cachedWorkerPromise = null;
    throw err;
  });

  const resolved = await cachedWorkerPromise;
  return resolved.worker;
}

async function normalizeImageBlobForOcr(bytes: Uint8Array, mime: string): Promise<Blob> {
  if (
    mime === 'image/png' ||
    mime === 'image/jpeg' ||
    mime === 'image/bmp'
  ) {
    return new Blob([toArrayBuffer(bytes)], { type: mime });
  }
  if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return new Blob([toArrayBuffer(bytes)], { type: mime });
  }
  const bitmap = await createImageBitmap(new Blob([toArrayBuffer(bytes)], { type: mime }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    throw new Error('Could not initialize 2D OffscreenCanvas context for OCR decoding.');
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/png' });
}

class PdfOcrCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not acquire 2D OffscreenCanvas context for PDF OCR.');
    }
    return { canvas, context };
  }
  reset(pair: { canvas: OffscreenCanvas }, width: number, height: number) {
    pair.canvas.width = Math.max(1, width);
    pair.canvas.height = Math.max(1, height);
  }
  destroy(pair: { canvas: OffscreenCanvas | null; context: unknown }) {
    if (pair.canvas) {
      pair.canvas.width = 0;
      pair.canvas.height = 0;
    }
    pair.canvas = null;
    pair.context = null;
  }
}

async function rasterizePdfForOcr(
  pdfBytes: Uint8Array,
  pageRangeSpec: string,
): Promise<Array<{ pageNumber: number; blob: Blob }>> {
  if (typeof OffscreenCanvas === 'undefined') {
    throw new Error('PDF OCR requires OffscreenCanvas inside the browser worker.');
  }
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (typeof window === 'undefined' && typeof self !== 'undefined') {
    pdfjs.GlobalWorkerOptions.workerSrc = '/wasm/pdf/pdf.worker.min.mjs';
  }

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBytes),
    isOffscreenCanvasSupported: true,
    disableFontFace: true,
    CanvasFactory: PdfOcrCanvasFactory,
  });

  const pdf = await loadingTask.promise;
  const pageIndices = parsePageRanges(
    pageRangeSpec.trim().toLowerCase() === 'all' ? '' : pageRangeSpec,
    pdf.numPages,
  );
  const out: Array<{ pageNumber: number; blob: Blob }> = [];

  try {
    for (const zeroIdx of pageIndices) {
      const page = await pdf.getPage(zeroIdx + 1);
      const viewport = page.getViewport({ scale: 2.0 });
      const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        viewport,
      }).promise;
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      out.push({ pageNumber: zeroIdx + 1, blob });
    }
  } finally {
    await loadingTask.destroy();
  }
  return out;
}

export const runOcrExtract: LocalToolHandler = async (jobId, inputs, rawParams, onProgress) => {
  if (inputs.length === 0) {
    throw new Error('OCR requires at least one image or PDF file.');
  }

  const language = typeof rawParams.language === 'string' && rawParams.language.trim()
    ? rawParams.language.trim()
    : 'eng';
  const outputFormat = (
    rawParams.outputFormat === 'md' || rawParams.outputFormat === 'json'
      ? rawParams.outputFormat
      : 'txt'
  ) as 'txt' | 'md' | 'json';
  const pageRange = typeof rawParams.pageRange === 'string' ? rawParams.pageRange : '1-5';

  let activePercent = 12;
  onProgress?.({
    jobId,
    stage: 'initializing',
    percent: activePercent,
    message: `Initializing Tesseract (${language}) engine...`,
  });

  const worker = await getTesseractWorker(language, (prog, status) => {
    const scaled = Math.min(92, Math.max(activePercent, 15 + Math.round(prog * 70)));
    activePercent = scaled;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: scaled,
      message: `${status}...`,
    });
  });

  const pageJobs: Array<{ sourceName: string; pageNumber: number; blob: Blob }> = [];
  for (const input of inputs) {
    const bytes = getInputBytes(input);
    if (input.mime === 'application/pdf') {
      const rendered = await rasterizePdfForOcr(bytes, pageRange);
      for (const page of rendered) {
        pageJobs.push({ sourceName: input.name, pageNumber: page.pageNumber, blob: page.blob });
      }
    } else {
      const blob = await normalizeImageBlobForOcr(bytes, input.mime);
      pageJobs.push({ sourceName: input.name, pageNumber: 1, blob });
    }
  }

  const results: OcrPageResult[] = [];
  for (let i = 0; i < pageJobs.length; i += 1) {
    const item = pageJobs[i]!;
    onProgress?.({
      jobId,
      stage: 'processing',
      percent: Math.min(94, 25 + Math.round(((i + 0.5) / pageJobs.length) * 65)),
      message: `Recognizing ${item.sourceName} (page ${item.pageNumber})`,
    });

    const recognized = await worker.recognize(
      item.blob,
      {},
      { text: true, blocks: outputFormat === 'json' },
    );

    const words: OcrWordBox[] = [];
    if (outputFormat === 'json' && Array.isArray(recognized.data.blocks)) {
      for (const block of recognized.data.blocks) {
        for (const para of block.paragraphs ?? []) {
          for (const line of para.lines ?? []) {
            for (const word of line.words ?? []) {
              words.push({
                text: word.text,
                confidence: Number((word.confidence ?? 0).toFixed(2)),
                bbox: word.bbox,
              });
            }
          }
        }
      }
    }

    results.push({
      sourceName: item.sourceName,
      pageNumber: item.pageNumber,
      confidence: Number((recognized.data.confidence ?? 0).toFixed(2)),
      text: recognized.data.text ?? '',
      words,
    });
  }

  const formatted = formatOcrResults(results, outputFormat, language);
  const outBytes = new TextEncoder().encode(formatted.text);

  onProgress?.({ jobId, stage: 'writing', percent: 98, message: 'Finalizing OCR output' });

  return [
    {
      id: `${jobId}-ocr`,
      filename: replaceExtension(inputs[0]!.name, formatted.ext),
      mime: formatted.mime,
      bytes: toArrayBuffer(outBytes),
      previewKind: 'code',
      previewData: {
        text: formatted.text,
        sourceFormat: 'ocr',
        targetFormat: formatted.ext,
        mode: `${language} · ${results.length} page(s)`,
        lineCount: formatted.text.split('\n').length,
        byteSize: outBytes.byteLength,
      },
    },
  ];
};

export const AI_HANDLERS: Record<string, LocalToolHandler> = {
  'ocr-extract': runOcrExtract,
};

export function createAiEngineApi(scratch?: ScratchStorage) {
  return createDomainEngineApi(AI_HANDLERS, scratch);
}
