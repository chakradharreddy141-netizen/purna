'use client';

import {
  defaultRegistry,
  type WorkerInputPayload,
  type WorkerProgressEvent,
  type WorkerToolRequest,
  type WorkerToolResult,
} from '@purna/core';
import { isCloudApiConfigured, runCloudToolJob } from '@/lib/cloud-client';
import { runLocalToolJob } from '@/lib/worker-client';

export interface CloudWithFallbackResult extends WorkerToolResult {
  usedBrowserFallback?: boolean;
  fallbackNotice?: string;
}

const UTF8 = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { fatal: false });

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function pdfJsonToCsvBuffer(jsonText: string): ArrayBuffer {
  const parsed = JSON.parse(jsonText) as { pages?: Array<{ page: number; text: string }> };
  const rows: string[] = ['page,line,content'];
  for (const p of parsed.pages ?? []) {
    const segments = (p.text || '')
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) {
      rows.push(`${p.page},1,""`);
      continue;
    }
    segments.forEach((seg, idx) => {
      rows.push(`${p.page},${idx + 1},"${seg.replace(/"/g, '""')}"`);
    });
  }
  return toArrayBuffer(UTF8.encode(`${rows.join('\n')}\n`));
}

function asNextInput(result: WorkerToolResult, fallbackName: string): WorkerInputPayload {
  const out = result.outputs[0];
  if (!out || !out.bytes) {
    throw new Error('Fallback conversion step produced no output.');
  }
  return {
    id: out.id,
    name: out.filename || fallbackName,
    mime: out.mime,
    bytes: out.bytes,
  };
}

async function runBrowserFallbackForCloudTool(
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
): Promise<CloudWithFallbackResult | null> {
  const input = request.inputs[0];
  if (!input) return null;

  const notify = (percent: number, message: string) =>
    onProgress?.({ jobId: request.jobId, stage: 'processing', percent, message });

  if (request.toolId === 'pdf-to-office-pro') {
    const rawTarget = String(request.params.targetFormat || 'docx');
    const target = rawTarget === 'xlsx' ? 'xlsx' : rawTarget === 'docx-visual' ? 'docx-visual' : 'docx';

    if (target === 'docx-visual') {
      notify(30, 'Rendering high-DPI PDF pages locally in browser...');
      const rendered = await runLocalToolJob('pdf', {
        jobId: `${request.jobId}-render`,
        toolId: 'pdf-to-images',
        inputs: request.inputs,
        params: { format: 'png', scale: 2, pageRanges: '' },
      });
      notify(75, 'Packaging layout-preserved Word (.docx)...');
      const docxRes = await runLocalToolJob('docs', {
        jobId: `${request.jobId}-docx-visual`,
        toolId: 'markdown-to-docx',
        inputs: [asNextInput(rendered, input.name.replace(/\.pdf$/i, '.png'))],
        params: {
          title: input.name.replace(/\.[^.]+$/, ''),
          embedImagesMode: 'visual-pages',
        },
      });
      return {
        ...docxRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered exact page layouts into Word (.docx) locally in browser.',
      };
    }

    notify(25, 'Extracting PDF layout and paragraphs locally in browser...');
    const extracted = await runLocalToolJob('pdf', {
      jobId: `${request.jobId}-extract`,
      toolId: 'pdf-extract-text',
      inputs: request.inputs,
      params: { targetFormat: target === 'xlsx' ? 'json' : 'text' },
    });

    if (target === 'xlsx') {
      notify(70, 'Building Excel (.xlsx) workbook locally...');
      const rawJson = DECODER.decode(new Uint8Array(asNextInput(extracted, 'extracted.json').bytes!));
      const csvBytes = pdfJsonToCsvBuffer(rawJson);
      const xlsxRes = await runLocalToolJob('spreadsheets', {
        jobId: `${request.jobId}-xlsx`,
        toolId: 'spreadsheet-convert',
        inputs: [
          {
            id: `${input.id}-csv`,
            name: input.name.replace(/\.pdf$/i, '.csv'),
            mime: 'text/csv',
            bytes: csvBytes,
          },
        ],
        params: { targetFormat: 'xlsx' },
      });
      return {
        ...xlsxRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Processed locally via browser PDF text extractor and SheetJS (cloud API unconfigured).',
      };
    }

    notify(70, 'Packaging editable Word (.docx) locally...');
    const txtInput = asNextInput(extracted, input.name.replace(/\.pdf$/i, '.txt'));
    const docxRes = await runLocalToolJob('docs', {
      jobId: `${request.jobId}-docx`,
      toolId: 'markdown-to-docx',
      inputs: [txtInput],
      params: { title: input.name.replace(/\.[^.]+$/, ''), fontSizePt: 11, sourceKind: 'pdf-layout' },
    });
    return {
      ...docxRes,
      usedBrowserFallback: true,
      fallbackNotice: 'Processed locally via browser PDF layout extractor and DOCX builder (cloud API unconfigured).',
    };
  }

  if (request.toolId === 'office-to-pdf-pro') {
    const lower = input.name.toLowerCase();
    if (lower.endsWith('.docx')) {
      notify(35, 'Converting DOCX to PDF locally in browser...');
      const res = await runLocalToolJob('docs', { ...request, toolId: 'docx-to-pdf', params: {} }, onProgress);
      return {
        ...res,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered locally with the browser DOCX-to-PDF engine (LibreOffice cloud API unconfigured).',
      };
    }
    if (lower.endsWith('.odt') || lower.endsWith('.rtf')) {
      notify(35, 'Extracting ODT/RTF document locally...');
      const htmlStep = await runLocalToolJob('docs', {
        jobId: `${request.jobId}-odt`,
        toolId: 'odt-rtf-toolkit',
        inputs: request.inputs,
        params: { targetFormat: 'html' },
      });
      const pdfRes = await runLocalToolJob('docs', {
        jobId: `${request.jobId}-pdf`,
        toolId: 'markdown-html-pdf',
        inputs: [asNextInput(htmlStep, 'doc.html')],
        params: { targetFormat: 'pdf' },
      });
      return {
        ...pdfRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered locally in browser (LibreOffice cloud API unconfigured).',
      };
    }
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.md') || lower.endsWith('.txt')) {
      const pdfRes = await runLocalToolJob('docs', {
        jobId: request.jobId,
        toolId: 'markdown-html-pdf',
        inputs: request.inputs,
        params: { targetFormat: 'pdf' },
      });
      return {
        ...pdfRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered locally in browser (LibreOffice cloud API unconfigured).',
      };
    }
  }

  if (request.toolId === 'pdf-security-pro' && request.params.action === 'optimize') {
    notify(40, 'Optimizing PDF structure locally in browser...');
    const res = await runLocalToolJob('pdf', { ...request, toolId: 'pdf-compress', params: {} }, onProgress);
    return {
      ...res,
      usedBrowserFallback: true,
      fallbackNotice: 'Optimized locally via pdf-lib (Ghostscript cloud API unconfigured).',
    };
  }

  if (request.toolId === 'tabular-polars-pro') {
    notify(40, 'Converting dataset locally via SheetJS/DuckDB WASM...');
    const res = await runLocalToolJob(
      'spreadsheets',
      {
        jobId: request.jobId,
        toolId: 'spreadsheet-convert',
        inputs: request.inputs,
        params: { targetFormat: String(request.params.targetFormat || 'parquet') },
      },
      onProgress,
    );
    return {
      ...res,
      usedBrowserFallback: true,
      fallbackNotice: 'Converted locally in browser (Polars cloud API unconfigured).',
    };
  }

  if (request.toolId === 'ebook-convert-calibre') {
    const target = String(request.params.targetFormat || 'epub');
    if (input.mime === 'application/epub+zip' && ['html', 'txt', 'pdf', 'docx'].includes(target)) {
      notify(35, 'Extracting EPUB locally in browser...');
      const extracted = await runLocalToolJob('ebooks', {
        jobId: `${request.jobId}-epub`,
        toolId: 'epub-inspector-extract',
        inputs: request.inputs,
        params: { targetFormat: target === 'txt' ? 'txt' : target === 'html' ? 'html' : 'markdown' },
      });
      if (target === 'html' || target === 'txt') {
        return { ...extracted, usedBrowserFallback: true, fallbackNotice: 'Extracted locally in browser.' };
      }
      const nextIn = asNextInput(extracted, 'book.md');
      const finalRes =
        target === 'pdf'
          ? await runLocalToolJob('docs', {
              jobId: `${request.jobId}-pdf`,
              toolId: 'markdown-html-pdf',
              inputs: [nextIn],
              params: { targetFormat: 'pdf' },
            })
          : await runLocalToolJob('docs', {
              jobId: `${request.jobId}-docx`,
              toolId: 'markdown-to-docx',
              inputs: [nextIn],
              params: { title: input.name.replace(/\.[^.]+$/, ''), fontSizePt: 11 },
            });
      return { ...finalRes, usedBrowserFallback: true, fallbackNotice: 'Converted locally in browser.' };
    }
    if ((input.mime === 'text/markdown' || input.mime === 'text/html') && target === 'epub') {
      const res = await runLocalToolJob(
        'ebooks',
        { jobId: request.jobId, toolId: 'markdown-to-epub', inputs: request.inputs, params: { title: input.name } },
        onProgress,
      );
      return { ...res, usedBrowserFallback: true, fallbackNotice: 'Built EPUB locally in browser.' };
    }
  }

  const tool = defaultRegistry.getById(request.toolId);
  if (tool && tool.engineTarget !== 'cloud-queue') {
    const res = await runLocalToolJob(tool.domain, request, onProgress);
    return {
      ...res,
      usedBrowserFallback: true,
      fallbackNotice: 'Processed locally via browser WebAssembly engine (cloud API unconfigured).',
    };
  }

  return null;
}

export async function runCloudJobWithFallback(
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
  onRemoteJobId?: (remoteJobId: string) => void,
  signal?: AbortSignal,
): Promise<CloudWithFallbackResult> {
  if (isCloudApiConfigured()) {
    try {
      return await runCloudToolJob(request, onProgress, onRemoteJobId, signal);
    } catch (error) {
      const msg = (error as Error).message || '';
      const isConnectivityError =
        !signal?.aborted &&
        (/Could not reach Purna cloud compute API/i.test(msg) || /Failed to fetch|NetworkError/i.test(msg));
      if (!isConnectivityError) {
        throw error;
      }
    }
  }

  const fallback = await runBrowserFallbackForCloudTool(request, onProgress);
  if (fallback) {
    return fallback;
  }

  throw new Error(
    `This operation (${request.toolId}) requires the Purna FastAPI + Docker cloud API. Deploy infra/docker-compose.prod.yml and set NEXT_PUBLIC_API_URL to enable it across devices.`,
  );
}
