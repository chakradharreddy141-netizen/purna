'use client';
import { localOnlyEnabled } from './processing-mode';

import {
  defaultRegistry,
  evaluateLocalGuardrail,
  type WorkerInputPayload,
  type WorkerProgressEvent,
  type WorkerToolRequest,
  type WorkerToolResult,
} from '@purna/core';
import { isCloudApiConfigured, runCloudToolJob } from '@/lib/cloud-client';
import { isJobCancelledError, JobCancelledError, runLocalToolJob } from '@/lib/worker-client';

export interface CloudWithFallbackResult extends WorkerToolResult {
  usedBrowserFallback?: boolean;
  fallbackNotice?: string;
}

/**
 * Return true when a cloud-queue tool provides a built-in local WebAssembly/Worker
 * fallback so it can still execute safely while "Local only" is enabled.
 */
export function supportsBrowserFallbackInLocalMode(
  toolId: string,
  params: Record<string, unknown> = {},
): boolean {
  if (
    toolId === 'pdf-to-office-pro' ||
    toolId === 'office-to-pdf-pro' ||
    toolId === 'tabular-polars-pro' ||
    toolId === 'ebook-convert-calibre'
  ) {
    return true;
  }
  if (toolId === 'pdf-security-pro') {
    return params.action === 'optimize';
  }
  return false;
}

const UTF8 = new TextEncoder();
const DECODER = new TextDecoder('utf-8', { fatal: false });

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function sanitizeCsvFormulaCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function pdfJsonToCsvBuffer(jsonText: string): ArrayBuffer {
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
      rows.push(`${p.page},${idx + 1},${sanitizeCsvFormulaCell(seg)}`);
    });
  }
  return toArrayBuffer(UTF8.encode(`${rows.join('\n')}\n`));
}

export function isConnectivityError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted || isJobCancelledError(error)) {
    return false;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return (
    /Could not reach Purna cloud compute API/i.test(msg) ||
    /Failed to fetch|NetworkError|Load failed/i.test(msg) ||
    /\b(?:HTTP\s*)?(?:502|503)\b/i.test(msg)
  );
}

function resolveFallbackGuardrailTarget(request: WorkerToolRequest): {
  engineTarget: 'hybrid';
  cloudFallbackThresholdMB: { mobile: number; desktop: number };
} {
  const mappedLocalId =
    request.toolId === 'pdf-to-office-pro'
      ? request.params.targetFormat === 'docx-visual'
        ? 'pdf-to-images'
        : 'pdf-extract-text'
      : request.toolId === 'office-to-pdf-pro'
        ? 'docx-to-pdf'
        : request.toolId === 'pdf-security-pro'
          ? 'pdf-compress'
          : request.toolId === 'tabular-polars-pro'
            ? 'spreadsheet-convert'
            : request.toolId === 'ebook-convert-calibre'
              ? 'epub-inspector-extract'
              : request.toolId;

  const tool = defaultRegistry.getById(mappedLocalId) ?? defaultRegistry.getById(request.toolId);
  const threshold = tool?.cloudFallbackThresholdMB;
  if (threshold && (threshold.desktop > 0 || threshold.mobile > 0)) {
    return {
      engineTarget: 'hybrid',
      cloudFallbackThresholdMB: {
        mobile: threshold.mobile > 0 ? Math.min(threshold.mobile, 15) : 15,
        desktop: threshold.desktop > 0 ? Math.min(threshold.desktop, 60) : 60,
      },
    };
  }
  return {
    engineTarget: 'hybrid',
    cloudFallbackThresholdMB: { mobile: 15, desktop: 60 },
  };
}

function computeRequestBytes(inputs: WorkerInputPayload[]): number {
  return inputs.reduce((sum, input) => {
    if (input.bytes) return sum + input.bytes.byteLength;
    if (typeof input.rawText === 'string') return sum + input.rawText.length * 2;
    return sum;
  }, 0);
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
  signal?: AbortSignal,
): Promise<CloudWithFallbackResult | null> {
  if (signal?.aborted) {
    throw new JobCancelledError();
  }

  const input = request.inputs[0];
  if (!input) return null;

  const guardrail = evaluateLocalGuardrail(
    resolveFallbackGuardrailTarget(request),
    computeRequestBytes(request.inputs),
    false,
  );
  if (guardrail.recommendedMode === 'cloud-recommended') {
    throw new Error(
      `${guardrail.reason} Browser fallback was halted to keep this device tab responsive.`,
    );
  }

  const notify = (percent: number, message: string) =>
    onProgress?.({ jobId: request.jobId, stage: 'processing', percent, message });

  if (request.toolId === 'pdf-to-office-pro') {
    const rawTarget = String(request.params.targetFormat || 'docx');
    const target = rawTarget === 'xlsx' ? 'xlsx' : rawTarget === 'docx-visual' ? 'docx-visual' : 'docx';

    if (target === 'docx-visual') {
      notify(30, 'Rendering high-DPI PDF pages locally in browser...');
      const rendered = await runLocalToolJob(
        'pdf',
        {
          jobId: `${request.jobId}-render`,
          toolId: 'pdf-to-images',
          inputs: request.inputs,
          params: { format: 'png', scale: 2, pageRanges: '' },
        },
        onProgress,
        signal,
      );
      if (signal?.aborted) throw new JobCancelledError();
      notify(75, 'Packaging layout-preserved Word (.docx)...');
      const docxRes = await runLocalToolJob(
        'docs',
        {
          jobId: `${request.jobId}-docx-visual`,
          toolId: 'markdown-to-docx',
          inputs: [asNextInput(rendered, input.name.replace(/\.pdf$/i, '.png'))],
          params: {
            title: input.name.replace(/\.[^.]+$/, ''),
            embedImagesMode: 'visual-pages',
          },
        },
        onProgress,
        signal,
      );
      return {
        ...docxRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered exact page layouts into Word (.docx) locally in browser.',
      };
    }

    notify(25, 'Extracting PDF layout and paragraphs locally in browser...');
    const extracted = await runLocalToolJob(
      'pdf',
      {
        jobId: `${request.jobId}-extract`,
        toolId: 'pdf-extract-text',
        inputs: request.inputs,
        params: { targetFormat: target === 'xlsx' ? 'json' : 'text' },
      },
      onProgress,
      signal,
    );
    if (signal?.aborted) throw new JobCancelledError();

    if (target === 'xlsx') {
      notify(70, 'Building Excel (.xlsx) workbook locally...');
      const rawJson = DECODER.decode(new Uint8Array(asNextInput(extracted, 'extracted.json').bytes!));
      const csvBytes = pdfJsonToCsvBuffer(rawJson);
      const xlsxRes = await runLocalToolJob(
        'spreadsheets',
        {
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
        },
        onProgress,
        signal,
      );
      return {
        ...xlsxRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Processed locally via browser PDF text extractor and SheetJS.',
      };
    }

    notify(70, 'Packaging editable Word (.docx) locally...');
    const txtInput = asNextInput(extracted, input.name.replace(/\.pdf$/i, '.txt'));
    const docxRes = await runLocalToolJob(
      'docs',
      {
        jobId: `${request.jobId}-docx`,
        toolId: 'markdown-to-docx',
        inputs: [txtInput],
        params: { title: input.name.replace(/\.[^.]+$/, ''), fontSizePt: 11, sourceKind: 'pdf-layout' },
      },
      onProgress,
      signal,
    );
    return {
      ...docxRes,
      usedBrowserFallback: true,
      fallbackNotice: 'Processed locally via browser PDF layout extractor and DOCX builder.',
    };
  }

  if (request.toolId === 'office-to-pdf-pro') {
    const lower = input.name.toLowerCase();
    if (lower.endsWith('.docx')) {
      notify(35, 'Converting DOCX to PDF locally in browser...');
      const res = await runLocalToolJob(
        'docs',
        { ...request, toolId: 'docx-to-pdf', params: {} },
        onProgress,
        signal,
      );
      return {
        ...res,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered locally with the browser DOCX-to-PDF engine (LibreOffice cloud API unconfigured).',
      };
    }
    if (lower.endsWith('.odt') || lower.endsWith('.rtf')) {
      notify(35, 'Extracting ODT/RTF document locally...');
      const htmlStep = await runLocalToolJob(
        'docs',
        {
          jobId: `${request.jobId}-odt`,
          toolId: 'odt-rtf-toolkit',
          inputs: request.inputs,
          params: { targetFormat: 'html' },
        },
        onProgress,
        signal,
      );
      if (signal?.aborted) throw new JobCancelledError();
      const pdfRes = await runLocalToolJob(
        'docs',
        {
          jobId: `${request.jobId}-pdf`,
          toolId: 'markdown-html-pdf',
          inputs: [asNextInput(htmlStep, 'doc.html')],
          params: { targetFormat: 'pdf' },
        },
        onProgress,
        signal,
      );
      return {
        ...pdfRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered locally in browser (LibreOffice cloud API unconfigured).',
      };
    }
    if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.md') || lower.endsWith('.txt')) {
      const pdfRes = await runLocalToolJob(
        'docs',
        {
          jobId: request.jobId,
          toolId: 'markdown-html-pdf',
          inputs: request.inputs,
          params: { targetFormat: 'pdf' },
        },
        onProgress,
        signal,
      );
      return {
        ...pdfRes,
        usedBrowserFallback: true,
        fallbackNotice: 'Rendered locally in browser (LibreOffice cloud API unconfigured).',
      };
    }
  }

  if (request.toolId === 'pdf-security-pro' && request.params.action === 'optimize') {
    notify(40, 'Optimizing PDF structure locally in browser...');
    const res = await runLocalToolJob(
      'pdf',
      { ...request, toolId: 'pdf-compress', params: {} },
      onProgress,
      signal,
    );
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
      signal,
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
      const extracted = await runLocalToolJob(
        'ebooks',
        {
          jobId: `${request.jobId}-epub`,
          toolId: 'epub-inspector-extract',
          inputs: request.inputs,
          params: { targetFormat: target === 'txt' ? 'txt' : target === 'html' ? 'html' : 'markdown' },
        },
        onProgress,
        signal,
      );
      if (target === 'html' || target === 'txt') {
        return { ...extracted, usedBrowserFallback: true, fallbackNotice: 'Extracted locally in browser.' };
      }
      if (signal?.aborted) throw new JobCancelledError();
      const nextIn = asNextInput(extracted, 'book.md');
      const finalRes =
        target === 'pdf'
          ? await runLocalToolJob(
              'docs',
              {
                jobId: `${request.jobId}-pdf`,
                toolId: 'markdown-html-pdf',
                inputs: [nextIn],
                params: { targetFormat: 'pdf' },
              },
              onProgress,
              signal,
            )
          : await runLocalToolJob(
              'docs',
              {
                jobId: `${request.jobId}-docx`,
                toolId: 'markdown-to-docx',
                inputs: [nextIn],
                params: { title: input.name.replace(/\.[^.]+$/, ''), fontSizePt: 11 },
              },
              onProgress,
              signal,
            );
      return { ...finalRes, usedBrowserFallback: true, fallbackNotice: 'Converted locally in browser.' };
    }
    if ((input.mime === 'text/markdown' || input.mime === 'text/html') && target === 'epub') {
      const res = await runLocalToolJob(
        'ebooks',
        { jobId: request.jobId, toolId: 'markdown-to-epub', inputs: request.inputs, params: { title: input.name } },
        onProgress,
        signal,
      );
      return { ...res, usedBrowserFallback: true, fallbackNotice: 'Built EPUB locally in browser.' };
    }
  }

  const tool = defaultRegistry.getById(request.toolId);
  if (tool && tool.engineTarget !== 'cloud-queue') {
    const res = await runLocalToolJob(tool.domain, request, onProgress, signal);
    return {
      ...res,
      usedBrowserFallback: true,
      fallbackNotice: 'Processed locally via browser WebAssembly engine.',
    };
  }

  return null;
}

export async function runCloudJobWithFallback(
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
  onRemoteJobId?: (remoteJobId: string, jobToken?: string) => void,
  signal?: AbortSignal,
): Promise<CloudWithFallbackResult> {
  if (signal?.aborted) {
    throw new JobCancelledError();
  }

  const localOnly = localOnlyEnabled();
  if (!localOnly && isCloudApiConfigured()) {
    try {
      return await runCloudToolJob(request, onProgress, onRemoteJobId, signal);
    } catch (error) {
      if (!isConnectivityError(error, signal)) {
        throw error;
      }
    }
  }

  const fallback = await runBrowserFallbackForCloudTool(request, onProgress, signal);
  if (fallback) {
    return fallback;
  }

  if (localOnly) {
    throw new Error('No on-device option is available. Local only is enabled. No file was uploaded.');
  }
  throw new Error(
    `This operation (${request.toolId}) requires the Purna FastAPI + Docker cloud API. Deploy infra/docker-compose.prod.yml and set NEXT_PUBLIC_API_URL to enable it across devices.`,
  );
}
