'use client';

import type {
  ToolDomain,
  WorkerEngineApi,
  WorkerInputPayload,
  WorkerOutputArtifact,
  WorkerProgressEvent,
  WorkerToolRequest,
  WorkerToolResult,
} from '@purna/core';
import { proxy, releaseProxy, transfer, wrap, type Remote } from 'comlink';

export const WORKER_INIT_TIMEOUT_MS = 15_000;

const DOMAIN_WORKER_URLS: Partial<Record<ToolDomain, string>> = {
  'dev-text': '/workers/local-engine.js',
  pdf: '/workers/pdf-engine.js',
  images: '/workers/images-engine.js',
  spreadsheets: '/workers/spreadsheets-engine.js',
  docs: '/workers/docs-engine.js',
  archives: '/workers/archives-engine.js',
  ebooks: '/workers/ebooks-engine.js',
  fonts: '/workers/fonts-engine.js',
  audio: '/workers/media-engine.js',
  video: '/workers/media-engine.js',
  ai: '/workers/ai-engine.js',
};

export class JobCancelledError extends Error {
  constructor(message = 'Job cancelled by user.') {
    super(message);
    this.name = 'AbortError';
  }
}

export function isJobCancelledError(error: unknown): boolean {
  if (error instanceof JobCancelledError) return true;
  if (typeof DOMException !== 'undefined' && error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  return error instanceof Error && (error.name === 'AbortError' || error.name === 'JobCancelledError');
}

interface WorkerPoolEntry {
  worker: Worker;
  remote: Remote<WorkerEngineApi>;
  ready: boolean;
  readyPromise: Promise<void> | null;
}

const workerPool = new Map<ToolDomain, WorkerPoolEntry>();
const cancelledJobIds = new Set<string>();
const activeJobs = new Map<
  string,
  { domain: ToolDomain; entry?: WorkerPoolEntry; reject: (err: Error) => void }
>();

function rejectActiveJobsForEntry(entry: WorkerPoolEntry, error: Error): void {
  for (const [jobId, job] of activeJobs.entries()) {
    if (job.entry === entry) {
      activeJobs.delete(jobId);
      job.reject(cancelledJobIds.has(jobId) ? new JobCancelledError() : error);
    }
  }
}

function terminateWorkerEntry(domain: ToolDomain, targetEntry: WorkerPoolEntry | undefined): void {
  if (!targetEntry) return;
  rejectActiveJobsForEntry(targetEntry, new JobCancelledError());
  if (workerPool.get(domain) === targetEntry) {
    workerPool.delete(domain);
  }
  targetEntry.worker.onerror = null;
  targetEntry.worker.onmessageerror = null;
  try {
    targetEntry.remote[releaseProxy]();
  } catch {
    // Ignore proxy release errors after termination
  }
  targetEntry.worker.terminate();
}

async function ensureDomainWorker(
  domain: ToolDomain,
  jobId: string,
  onProgress?: (event: WorkerProgressEvent) => void,
  signal?: AbortSignal,
  initTimeoutMs = WORKER_INIT_TIMEOUT_MS,
): Promise<WorkerPoolEntry> {
  if (typeof Worker === 'undefined') {
    throw new Error('Worker client can only run in a browser environment.');
  }

  if (signal?.aborted || cancelledJobIds.has(jobId)) {
    cancelledJobIds.delete(jobId);
    throw new JobCancelledError();
  }

  const existing = workerPool.get(domain);
  if (existing) {
    if (existing.ready) {
      return existing;
    }
    if (existing.readyPromise) {
      let onAbort: (() => void) | undefined;
      try {
        if (signal) {
          await Promise.race([
            existing.readyPromise,
            new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(new JobCancelledError());
              signal.addEventListener('abort', onAbort, { once: true });
            }),
          ]);
        } else {
          await existing.readyPromise;
        }
      } catch (err) {
        if (signal?.aborted || cancelledJobIds.has(jobId)) {
          throw new JobCancelledError();
        }
        if (!(isJobCancelledError(err) && workerPool.get(domain) !== existing)) {
          throw err;
        }
      } finally {
        if (onAbort && signal) signal.removeEventListener('abort', onAbort);
      }

      if (workerPool.get(domain) === existing && existing.ready) {
        return existing;
      }
      return ensureDomainWorker(domain, jobId, onProgress, signal, initTimeoutMs);
    }
  }

  const workerPath = DOMAIN_WORKER_URLS[domain];
  if (!workerPath) {
    throw new Error(`No local worker bundle configured for domain "${domain}".`);
  }
  const rev = process.env.NEXT_PUBLIC_WORKER_REV || 'v2';
  const workerUrl = `${workerPath}?v=${encodeURIComponent(rev)}`;

  onProgress?.({
    jobId,
    stage: 'initializing',
    percent: 4,
    message: `Loading ${domain} engine bundle...`,
  });

  const worker = new Worker(workerUrl);
  const remote = wrap<WorkerEngineApi>(worker);
  const entry: WorkerPoolEntry = { worker, remote, ready: false, readyPromise: null };
  workerPool.set(domain, entry);

  let rejectInit: ((err: Error) => void) | null = null;
  const errorPromise = new Promise<never>((_resolve, reject) => {
    rejectInit = reject;
  });

  worker.onerror = (event: ErrorEvent) => {
    const err = new Error(event?.message || `Worker error in ${domain} engine.`);
    rejectInit?.(err);
    rejectActiveJobsForEntry(entry, err);
    terminateWorkerEntry(domain, entry);
  };

  worker.onmessageerror = () => {
    const err = new Error(`Malformed message received from ${domain} worker.`);
    rejectInit?.(err);
    rejectActiveJobsForEntry(entry, err);
    terminateWorkerEntry(domain, entry);
  };

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Timed out loading ${domain} engine bundle after ${Math.round(initTimeoutMs / 1000)}s.`));
    }, initTimeoutMs);
  });

  let onAbort: (() => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    activeJobs.set(jobId, { domain, entry, reject });
    if (signal) {
      onAbort = () => {
        cancelledJobIds.add(jobId);
        reject(new JobCancelledError());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });

  const readyPromise = Promise.race([
    remote.ping().then(() => {
      entry.ready = true;
    }),
    errorPromise,
    timeoutPromise,
    abortPromise,
  ]);

  entry.readyPromise = readyPromise;

  try {
    await readyPromise;
    return entry;
  } catch (error) {
    terminateWorkerEntry(domain, entry);
    if (cancelledJobIds.has(jobId) || signal?.aborted) {
      throw new JobCancelledError();
    }
    throw error;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    if (onAbort && signal) signal.removeEventListener('abort', onAbort);
    activeJobs.delete(jobId);
    cancelledJobIds.delete(jobId);
    entry.readyPromise = null;
  }
}

export function resetDomainWorker(domain: ToolDomain): void {
  terminateWorkerEntry(domain, workerPool.get(domain));
}

export async function runLocalToolJob(
  domain: ToolDomain,
  request: WorkerToolRequest,
  onProgress?: (event: WorkerProgressEvent) => void,
  signal?: AbortSignal,
): Promise<WorkerToolResult> {
  if (signal?.aborted || cancelledJobIds.has(request.jobId)) {
    cancelledJobIds.delete(request.jobId);
    throw new JobCancelledError();
  }

  const entry = await ensureDomainWorker(domain, request.jobId, onProgress, signal);
  const { remote } = entry;

  if (signal?.aborted || cancelledJobIds.has(request.jobId)) {
    cancelledJobIds.delete(request.jobId);
    throw new JobCancelledError();
  }

  const transferables: ArrayBuffer[] = [];
  const clonedInputs: WorkerInputPayload[] = request.inputs.map((input) => {
    if (!input.bytes) return input;
    const copy = input.bytes.slice(0);
    transferables.push(copy);
    return { ...input, bytes: copy };
  });

  const payload = transfer({ ...request, inputs: clonedInputs }, transferables);
  const progressCb = onProgress ? proxy(onProgress) : undefined;

  let cancelReject!: (err: Error) => void;
  const cancelPromise = new Promise<never>((_resolve, reject) => {
    cancelReject = reject;
  });
  activeJobs.set(request.jobId, { domain, entry, reject: cancelReject });

  const onAbort = () => {
    cancelledJobIds.add(request.jobId);
    cancelReject(new JobCancelledError());
    void cancelLocalToolJob(domain, request.jobId);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    return await Promise.race([remote.runTool(payload, progressCb), cancelPromise]);
  } catch (error) {
    if (cancelledJobIds.has(request.jobId) || signal?.aborted) {
      throw new JobCancelledError();
    }
    throw error;
  } finally {
    activeJobs.delete(request.jobId);
    cancelledJobIds.delete(request.jobId);
    signal?.removeEventListener('abort', onAbort);
    if (progressCb && typeof (progressCb as unknown as { [releaseProxy]?: () => void })[releaseProxy] === 'function') {
      try {
        (progressCb as unknown as { [releaseProxy]: () => void })[releaseProxy]();
      } catch {
        // Ignore release errors on terminated workers
      }
    }
  }
}

export async function cancelLocalToolJob(domain: ToolDomain, jobId: string): Promise<void> {
  const active = activeJobs.get(jobId);
  const targetEntry = active?.entry ?? workerPool.get(domain);
  if (active) {
    cancelledJobIds.add(jobId);
    activeJobs.delete(jobId);
    active.reject(new JobCancelledError());
  }

  if (!targetEntry) return;
  // Detach from the pool synchronously before any async RPC wait so newer jobs spawn a fresh worker cleanly.
  if (workerPool.get(domain) === targetEntry) {
    workerPool.delete(domain);
  }
  if (!targetEntry.ready) {
    terminateWorkerEntry(domain, targetEntry);
    return;
  }
  try {
    await Promise.race([
      targetEntry.remote.cancelJob(jobId).catch(() => {}),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 250);
      }),
    ]);
  } finally {
    terminateWorkerEntry(domain, targetEntry);
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

export function downloadArtifact(artifact: WorkerOutputArtifact): void {
  const blobPart: BlobPart = artifact.bytes ? new Uint8Array(artifact.bytes) : '';
  const blob = new Blob([blobPart], { type: artifact.mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = artifact.filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
