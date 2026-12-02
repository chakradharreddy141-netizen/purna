'use client';

export interface RenderedPdfPage {
  pageNumber: number;
  dataUrl: string;
}

export interface PdfThumbnailBundle {
  pageCount: number;
  pages: RenderedPdfPage[];
}

const thumbCache = new WeakMap<ArrayBuffer, Map<string, Promise<PdfThumbnailBundle>>>();

async function loadPdfDocument(pdfBytes: ArrayBuffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/wasm/pdf/pdf.worker.min.mjs';
  return pdfjs.getDocument({ data: new Uint8Array(pdfBytes.slice(0)) });
}

async function renderPageDataUrl(
  doc: Awaited<ReturnType<typeof loadPdfDocument>>['promise'] extends Promise<infer D> ? D : never,
  pageNum: number,
  scale: number,
): Promise<string> {
  const page = await doc.getPage(pageNum);
  try {
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL('image/png');
  } finally {
    page.cleanup?.();
  }
}

/** Render page thumbnails for a PDF buffer locally, memoized by buffer identity and options. */
export function renderPdfThumbnails(
  pdfBytes: ArrayBuffer,
  options: { maxPages?: number; scale?: number } = {},
): Promise<PdfThumbnailBundle> {
  const maxPages = options.maxPages ?? 30;
  const scale = options.scale ?? 0.35;
  const cacheKey = `${maxPages}:${scale}`;

  let byOptions = thumbCache.get(pdfBytes);
  if (!byOptions) {
    byOptions = new Map();
    thumbCache.set(pdfBytes, byOptions);
  }

  const cached = byOptions.get(cacheKey);
  if (cached) return cached;

  const task = (async () => {
    const loadingTask = await loadPdfDocument(pdfBytes);
    try {
      const doc = await loadingTask.promise;
      const limit = Math.min(doc.numPages, maxPages);
      const pages: RenderedPdfPage[] = [];
      for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
        if (pageNumber <= limit) {
          pages.push({ pageNumber, dataUrl: await renderPageDataUrl(doc, pageNumber, scale) });
        } else {
          pages.push({ pageNumber, dataUrl: '' });
        }
      }
      return { pageCount: doc.numPages, pages };
    } finally {
      await loadingTask.destroy();
    }
  })().catch((err) => {
    byOptions?.delete(cacheKey);
    throw err;
  });

  byOptions.set(cacheKey, task);
  return task;
}

/** Render one page of a PDF at higher clarity for live inspection before export. */
export async function renderPdfSinglePage(
  pdfBytes: ArrayBuffer,
  pageNumber: number,
  scale = 1.25,
): Promise<string> {
  const loadingTask = await loadPdfDocument(pdfBytes);
  try {
    const doc = await loadingTask.promise;
    const bounded = Math.min(Math.max(1, pageNumber), doc.numPages);
    return await renderPageDataUrl(doc, bounded, scale);
  } finally {
    await loadingTask.destroy();
  }
}
